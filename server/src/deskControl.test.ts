import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { describe, expect, it, vi } from 'vitest';
import { createDeskRouter } from './deskControl.js';
import type { PcRunner } from './providers/pcControl.js';

async function withRouter(run: PcRunner | undefined, check: (url: string) => Promise<void>) {
  const app = express();
  app.use(express.json());
  app.use('/api/desk', createDeskRouter(run));
  const server = app.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const { port } = server.address() as AddressInfo;
    await check(`http://127.0.0.1:${port}/api/desk`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

function post(url: string, body: unknown) {
  return fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('desktop AI sessions', () => {
  it('reads session states and sends fixed start commands to the Pi', async () => {
    const starting = { codex: 'starting', claude: 'open' };
    const run = vi.fn<PcRunner>().mockImplementation(async ([command]) => ({
      code: 0,
      stdout: command === 'agent-status'
        ? 'ssh banner\n{"ok":true,"sessions":[{"agent":"codex","phase":"starting"},{"agent":"claude","phase":"running","lastLine":"private"}]}'
        : '{"ok":true}',
    }));
    await withRouter(run, async (url) => {
      const response = await fetch(url);
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(await response.json()).toEqual(starting);
      expect(await (await post(`${url}/codex/start`, { tool: 'codex', confirm: 'start' })).json()).toEqual(starting);
      expect((await post(`${url}/claude/stop`, { tool: 'claude', confirm: 'stop' })).status).toBe(200);
    });
    expect(run.mock.calls).toEqual([
      [['agent-status']], [['agent-start', 'codex']], [['agent-status']], [['agent-stop', 'claude']], [['agent-status']],
    ]);
  });

  it('reports the root session that the workspace controls even when a folder session also exists', async () => {
    const run = vi.fn<PcRunner>().mockResolvedValue({
      code: 0,
      stdout: JSON.stringify({
        ok: true,
        sessions: [
          { agent: 'claude', phase: 'running', folder: null },
          { agent: 'claude', phase: 'ended', folder: 'ExampleRepo' },
        ],
      }),
    });
    await withRouter(run, async (url) => {
      expect(await (await fetch(url)).json()).toEqual({ codex: 'idle', claude: 'open' });
    });
  });

  it('rejects a mismatched confirmation, form post, or unknown tool before calling the Pi', async () => {
    const run = vi.fn<PcRunner>();
    await withRouter(run, async (url) => {
      expect((await post(`${url}/codex/start`, { tool: 'claude', confirm: 'start' })).status).toBe(400);
      expect((await post(`${url}/shell/start`, { tool: 'shell', confirm: 'start' })).status).toBe(400);
      expect((await fetch(`${url}/codex/stop`, { method: 'POST', body: new URLSearchParams({ tool: 'codex', confirm: 'stop' }) })).status).toBe(400);
    });
    expect(run).not.toHaveBeenCalled();
  });

  it('reports the Pi as unavailable when a status response is unexpected', async () => {
    const run = vi.fn<PcRunner>().mockResolvedValue({ stdout: '{"codex":"invalid","claude":"idle"}', code: 0 });
    await withRouter(run, async (url) => {
      const response = await fetch(url);
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({ error: 'desk-unavailable' });
    });
  });
});
