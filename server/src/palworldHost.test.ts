import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { describe, expect, it, vi } from 'vitest';
import { createPalworldRouter } from './palworldHost.js';
import type { PcRunner } from './providers/pcControl.js';

const TREKANT = '00000000000000000000000000000001';
const OTHER = '00000000000000000000000000000002';
const worlds = [{ id: TREKANT, name: 'trekant' }, { id: OTHER, name: '1.0' }];

async function withRouter(run: PcRunner | undefined, check: (url: string) => Promise<void>, catalogue?: URL) {
  const app = express();
  app.use(express.json());
  app.use('/api/palworld', createPalworldRouter(run, catalogue));
  const server = app.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const { port } = server.address() as AddressInfo;
    await check(`http://127.0.0.1:${port}/api/palworld`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

function host(url: string, worldId: string, confirm = 'host') {
  return fetch(`${url}/host`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ confirm, worldId }),
  });
}

function stop(url: string, worldId: string, confirm = 'stop') {
  return fetch(`${url}/stop`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ confirm, worldId }),
  });
}

describe('Palworld co-op hosting', () => {
  it('passes only the selected known world ID to the host controller', async () => {
    const run = vi.fn<PcRunner>().mockImplementation(async ([verb]) => ({
      code: 0,
      stdout: JSON.stringify({ worlds, job: verb === 'status' ? { phase: 'idle' } : { phase: 'waking', worldId: OTHER } }),
    }));
    await withRouter(run, async (url) => {
      const response = await host(url, OTHER);
      expect(response.status).toBe(202);
      expect(await response.json()).toEqual({ worlds, job: { phase: 'waking', worldId: OTHER }, canHost: true });
    });
    expect(run.mock.calls).toEqual([[['status']], [['host', OTHER]]]);
  });

  it('reuses an active code without restarting or switching worlds', async () => {
    const job = { phase: 'ready', worldId: TREKANT, code: 'DEMO12' };
    const run = vi.fn<PcRunner>().mockResolvedValue({ code: 0, stdout: JSON.stringify({ worlds, job }) });
    await withRouter(run, async (url) => {
      const response = await host(url, TREKANT);
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(await response.json()).toEqual({ worlds, job, canHost: true });
      expect((await host(url, OTHER)).status).toBe(409);
    });
    expect(run.mock.calls).toEqual([[['status']], [['status']]]);
  });

  it('rejects invalid selectors and unknown world IDs', async () => {
    const run = vi.fn<PcRunner>().mockResolvedValue({ code: 0, stdout: JSON.stringify({ worlds, job: { phase: 'idle' } }) });
    await withRouter(run, async (url) => {
      expect((await host(url, '../world')).status).toBe(400);
      expect((await host(url, 'f'.repeat(32))).status).toBe(404);
    });
    expect(run.mock.calls).toEqual([[['status']]]);
  });

  it('queues a save and exit for the matching running world without disclosing its code', async () => {
    const starting = { phase: 'ready', worldId: TREKANT, code: 'DEMO12', canStop: true };
    const stopping = { phase: 'stopping', worldId: TREKANT };
    const run = vi.fn<PcRunner>().mockImplementation(async ([verb]) => ({
      code: 0,
      stdout: JSON.stringify({ worlds, job: verb === 'status' ? starting : stopping }),
    }));
    await withRouter(run, async (url) => {
      expect((await stop(url, TREKANT, 'host')).status).toBe(400);
      expect((await stop(url, OTHER)).status).toBe(409);
      const accepted = await stop(url, TREKANT);
      expect(accepted.status).toBe(202);
      expect(await accepted.json()).toEqual({ worlds, job: stopping, canHost: true });
    });
    expect(run.mock.calls).toEqual([[['status']], [['status']], [['stop', TREKANT]]]);
  });

  it('allows ending a managed session after the host has taken damage', async () => {
    const job = { phase: 'failed', worldId: TREKANT, reason: 'unsafe-spawn', canStop: true };
    const run = vi.fn<PcRunner>()
      .mockResolvedValueOnce({ code: 0, stdout: JSON.stringify({ worlds, job }) })
      .mockResolvedValueOnce({ code: 0, stdout: JSON.stringify({ worlds, job: { phase: 'stopping', worldId: TREKANT } }) });
    await withRouter(run, async (url) => {
      expect((await stop(url, TREKANT)).status).toBe(202);
    });
    expect(run.mock.calls).toEqual([[['status']], [['stop', TREKANT]]]);
  });

  it('refuses to host a second world while one is open in the game itself', async () => {
    const job = { phase: 'in-game', worldId: TREKANT };
    const run = vi.fn<PcRunner>().mockResolvedValue({ code: 0, stdout: JSON.stringify({ worlds, job }) });
    await withRouter(run, async (url) => {
      expect((await host(url, OTHER)).status).toBe(409);
      expect((await stop(url, TREKANT)).status).toBe(409);
    });
    expect(run.mock.calls).toEqual([[['status']], [['status']]]);
  });

  it('asks the PC for the invite code of the world already open in-game', async () => {
    const run = vi.fn<PcRunner>().mockImplementation(async ([verb]) => ({
      code: 0,
      stdout: JSON.stringify({
        worlds, job: verb === 'status' ? { phase: 'in-game', worldId: TREKANT } : { phase: 'sign-in', worldId: TREKANT },
      }),
    }));
    await withRouter(run, async (url) => {
      expect((await host(url, TREKANT)).status).toBe(202);
    });
    expect(run.mock.calls).toEqual([[['status']], [['invite', TREKANT]]]);
  });

  it('hosts from the title screen when the game is open without a world', async () => {
    const run = vi.fn<PcRunner>().mockImplementation(async ([verb]) => ({
      code: 0,
      stdout: JSON.stringify({ worlds, job: verb === 'status' ? { phase: 'game-open' } : { phase: 'sign-in', worldId: OTHER } }),
    }));
    await withRouter(run, async (url) => {
      expect((await host(url, OTHER)).status).toBe(202);
    });
    expect(run.mock.calls).toEqual([[['status']], [['host', OTHER]]]);
  });

  it('never opens a world after an invite-only request loses its running world', async () => {
    const run = vi.fn<PcRunner>().mockResolvedValue({ code: 0, stdout: JSON.stringify({ worlds, job: { phase: 'idle' } }) });
    await withRouter(run, async (url) => expect((await host(url, TREKANT, 'invite')).status).toBe(409));
    expect(run.mock.calls).toEqual([[['status']]]);
  });

  it('can read an invite for the observed world before it is in the hosting catalogue', async () => {
    const run = vi.fn<PcRunner>().mockImplementation(async ([verb]) => ({
      code: 0,
      stdout: JSON.stringify({
        worlds: [], job: { phase: verb === 'status' ? 'in-game' : 'starting', worldId: TREKANT },
      }),
    }));
    await withRouter(run, async (url) => {
      expect((await host(url, OTHER, 'invite')).status).toBe(409);
      expect((await host(url, TREKANT, 'invite')).status).toBe(202);
      expect((await host(url, TREKANT)).status).toBe(404);
    });
    expect(run.mock.calls).toEqual([[['status']], [['status']], [['invite', TREKANT]], [['status']]]);
  });

  it('shares a validated live roster and invite when the host controls are disabled', async () => {
    const session = { id: 1, started_at: 1000, ended_at: null, saved_at: 1030,
      players: [{ id: OTHER, name: 'Guest', joined_at: 1030 }], events: [] };
    const job = { phase: 'ready', worldId: TREKANT, code: 'DEMO12', canStop: false, session };
    const state = { worlds, job, canHost: false };
    const run = vi.fn<PcRunner>().mockResolvedValue({ code: 0, stdout: JSON.stringify(state) });
    await withRouter(run, async (url) => {
      expect(await (await fetch(url)).json()).toEqual(state);
      expect((await host(url, OTHER)).status).toBe(404);
    });
  });

  it('rejects malformed roster data from the host PC', async () => {
    const job = { phase: 'ready', worldId: TREKANT, code: 'DEMO12', session: { id: 'unexpected' } };
    const run = vi.fn<PcRunner>().mockResolvedValue({ code: 0, stdout: JSON.stringify({ worlds, job }) });
    await withRouter(run, async (url) => {
      expect(await (await fetch(url)).json()).toEqual({ worlds: [], job: { phase: 'idle' }, canHost: false });
    });
  });

  it('tells an install without Palworld control apart from a host PC that is unreachable', async () => {
    const missing = new URL('./no-such-palworld-worlds.json', import.meta.url);
    await withRouter(undefined, async (url) => {
      const response = await fetch(url);
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ error: 'palworld-not-configured' });
    }, missing);
    const unreachable = vi.fn<PcRunner>().mockResolvedValue({ code: 1, stdout: '' });
    await withRouter(unreachable, async (url) => expect((await fetch(url)).status).toBe(503), missing);
  });
});
