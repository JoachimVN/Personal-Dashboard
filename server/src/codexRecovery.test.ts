import { once } from 'node:events';
import { mkdtemp, readFile, unlink, rmdir } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import express from 'express';
import { describe, expect, it, vi } from 'vitest';
import { parseCodexAccountLimits } from './providers/aiUsage/codexAccount.js';
import {
  RecoveryMonitor, confirmedLiveAccount, createCodexRecoveryRouter, createRecoveryBridge, earlyRecheckCandidates,
  parseRecoveryStatus, recoveryBridgeCommand, type RecoveryBridge,
} from './codexRecovery.js';
import type { PcRunner } from './providers/pcControl.js';

const id = 'a'.repeat(64);
const thread = '01abc000-0000-0000-0000-000000000001';
const now = Date.now();
const future = (now + 3_600_000) / 1000;
function pending(overrides = {}) {
  return {
    interruption_id: id, thread_id: thread, name: null, cwd_basename: 'my repo',
    state: 'waiting_reset', code: 'waiting_reset', category: 'usage_limit', overlays: [],
    terminal: false, detected_at: now / 1000 - 10, reset_at: future, next_retry_at: future + 60,
    cancel_requested: false, thread_enabled: true, hold: null, not_before: null, postponed_until: null,
    prompt: 'PRIVATE', ...overrides,
  };
}
function status(rows = [pending()], overrides = {}) {
  return {
    ok: true,
    status: {
      enabled: true, observe_only: false, watcher_running: true, watcher: { ticking: true },
      settings: { recover_usage_limit: true }, ...overrides,
    },
    pending: rows,
  };
}
function account(used: number, allowed: boolean | undefined, at = now, reset = future) {
  return parseCodexAccountLimits({
    ordinaryUsageAllowed: allowed,
    rateLimits: {
      primary: { usedPercent: used, windowDurationMins: 300, resetsAt: reset },
      secondary: { usedPercent: 81, windowDurationMins: 10080, resetsAt: future + 80_000 },
    },
  }, new Date(at));
}

describe('Codex recovery bridge', () => {
  it('allowlists fixed actions and exact IDs, and rejects injection', () => {
    expect(recoveryBridgeCommand('status')).toEqual(['exec', '--', expect.stringContaining('-Action status')]);
    expect(recoveryBridgeCommand('retry', id)[2]).toContain(`-InterruptionId '${id}'`);
    expect(() => recoveryBridgeCommand('retry', 'x; shutdown')).toThrow();
    expect(() => recoveryBridgeCommand('pause', id)).toThrow();
  });
  it('strips raw content and marks held or disabled rows ineligible', async () => {
    const run = vi.fn<PcRunner>().mockResolvedValue({
      code: 0, stdout: 'banner\n' + JSON.stringify(status([pending(), pending({ interruption_id: 'b'.repeat(64), hold: 'ask', overlays: ['held'] })])),
    });
    const result = await createRecoveryBridge(run).status();
    expect(result.pending.map((row) => row.canRetry)).toEqual([true, false]);
    expect(JSON.stringify(result)).not.toContain('PRIVATE');
    expect(parseRecoveryStatus(status([pending()], { enabled: false })).pending[0].canRetry).toBe(false);
    expect(parseRecoveryStatus(status([pending({ thread_enabled: false })])).pending[0].canRetry).toBe(false);
    expect(parseRecoveryStatus(status([pending({ cancel_requested: true })])).pending[0].canCancel).toBe(false);
  });

  it('shares passive queue reads and refreshes stale or changed watcher state', async () => {
    let at = now;
    const run = vi.fn<PcRunner>().mockResolvedValue({ code: 0, stdout: JSON.stringify(status()) });
    const bridge = createRecoveryBridge(run, () => at);
    await Promise.all([bridge.status(), bridge.status()]);
    expect(run).toHaveBeenCalledTimes(1);
    at += 30_000;
    await bridge.status();
    expect(run).toHaveBeenCalledTimes(2);
    await bridge.status(true);
    expect(run).toHaveBeenCalledTimes(3);
    await bridge.control('pause');
    await bridge.status();
    expect(run).toHaveBeenCalledTimes(5);
  });
});

describe('early live reset detection', () => {
  it('requires a fresh known blocked-to-allowed account and the same exact eligible waiting interruption', () => {
    const blocked = confirmedLiveAccount(account(100, false), now)!;
    const reset = confirmedLiveAccount(account(0, true, now + 500, future + 300), now + 500)!;
    const rows = parseRecoveryStatus(status()).pending;
    expect(earlyRecheckCandidates({ reading: blocked, interruptionIds: new Set([id]) }, reset, rows, now + 500)).toEqual(rows);
    expect(earlyRecheckCandidates(undefined, reset, rows, now + 500)).toEqual([]);
    expect(earlyRecheckCandidates({ reading: blocked, interruptionIds: new Set(['b'.repeat(64)]) }, reset, rows, now + 500)).toEqual([]);
    expect(earlyRecheckCandidates({ reading: blocked, interruptionIds: new Set([id]) }, reset, [{ ...rows[0], canRetry: false }], now + 500)).toEqual([]);
    expect(earlyRecheckCandidates({ reading: blocked, interruptionIds: new Set([id]) }, reset, [{ ...rows[0], resetAt: now / 1000 }], now + 500)).toEqual([]);
    expect(confirmedLiveAccount(account(0, undefined), now)).toBeUndefined();
    expect(confirmedLiveAccount(account(0, true, now - 200_000), now)).toBeUndefined();
  });

  it('requests one supported recheck and journals it only after confirmation, never a forced send', async () => {
    const folder = await mkdtemp(path.join(tmpdir(), 'codex-recovery-'));
    const file = path.join(folder, 'journal.json');
    const bridge: RecoveryBridge = {
      status: vi.fn(async () => parseRecoveryStatus(status())),
      control: vi.fn(async () => undefined),
    };
    let at = now;
    let reading = account(100, false);
    const monitor = new RecoveryMonitor(bridge, true, file, async () => reading, () => at);
    try {
      await monitor.tick();
      expect(bridge.control).not.toHaveBeenCalled();
      at += 1000;
      reading = account(0, true, at, future + 600);
      await monitor.tick();
      await monitor.tick();
      expect(bridge.control).toHaveBeenCalledExactlyOnceWith('retry', id);
      expect(JSON.parse(await readFile(file, 'utf8'))[0]).toContain(id);
      expect((await monitor.view()).lastEarlyRecheck?.count).toBe(1);
    } finally {
      await unlink(file).catch(() => undefined);
      await unlink(file + '.tmp').catch(() => undefined);
      await rmdir(folder);
    }
  });

  it('does nothing if the owner has paused recovery, or the account is already available when monitoring starts', async () => {
    const bridge: RecoveryBridge = {
      status: vi.fn(async () => parseRecoveryStatus(status([pending()], { enabled: false }))),
      control: vi.fn(async () => undefined),
    };
    const probe = vi.fn(async () => account(0, true));
    const monitor = new RecoveryMonitor(bridge, true, path.join(tmpdir(), 'does-not-write-recovery.json'), probe, () => now);
    await monitor.tick();
    expect(probe).not.toHaveBeenCalled();
    (bridge.status as ReturnType<typeof vi.fn>).mockImplementation(async () => parseRecoveryStatus(status()));
    await monitor.tick();
    expect(bridge.control).not.toHaveBeenCalled();
  });
});

describe('private recovery HTTP router', () => {
  it('requires the actual owner proxy identity and exact JSON confirmations; mock executes only supported actions', async () => {
    const bridge: RecoveryBridge = {
      status: vi.fn(async () => parseRecoveryStatus(status())),
      control: vi.fn(async () => undefined),
    };
    const monitor = new RecoveryMonitor(bridge, false, '');
    const app = express();
    app.use(express.json());
    app.use('/api/codex-recovery', createCodexRecoveryRouter(bridge, monitor, {
      ownerLogin: 'owner@example.test', serveHost: 'device.tailnet.ts.net',
    }));
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/codex-recovery`;
    const headers = { Host: 'device.tailnet.ts.net', 'Tailscale-User-Login': 'owner@example.test', 'Content-Type': 'application/json' };
    // Node's fetch owns the Host header. A raw HTTP request lets us exercise
    // the trusted proxy's exact forwarded Host and identity in this fixture.
    const call = (suffix = '', owner: Record<string, string> = {}, body?: unknown) =>
      new Promise<{ status: number; cacheControl?: string }>((resolve, reject) => {
        const raw = body === undefined ? undefined : JSON.stringify(body);
        const req = request(base + suffix, {
          method: raw === undefined ? 'GET' : 'POST',
          headers: { ...owner, ...(raw === undefined ? {} : { 'Content-Length': Buffer.byteLength(raw) }) },
        }, (response) => {
          response.resume();
          response.on('end', () => resolve({
            status: response.statusCode ?? 0,
            cacheControl: response.headers['cache-control'],
          }));
        });
        req.on('error', reject);
        req.end(raw);
      });
    const post = (action: string, body: unknown, owner = headers) => call('/' + action, owner, body);
    try {
      expect((await call()).status).toBe(403);
      expect((await call('', { ...headers, 'Tailscale-User-Login': 'guest@example.test' })).status).toBe(403);
      expect((await call('', { ...headers, Host: 'public.example.test' })).status).toBe(403);
      const get = await call('', headers);
      expect(get.status).toBe(200);
      expect(get.cacheControl).toBe('no-store');
      expect((await post('resume', { confirm: 'pause' })).status).toBe(400);
      expect((await post('cancel', { confirm: 'cancel', interruptionId: 'b'.repeat(64) })).status).toBe(409);
      expect((await post('retry', { confirm: 'retry', interruptionId: 'bad' })).status).toBe(400);
      expect(bridge.control).not.toHaveBeenCalled();
      expect((await post('pause', { confirm: 'pause' })).status).toBe(200);
      expect((await post('cancel', { confirm: 'cancel', interruptionId: id })).status).toBe(200);
      expect(bridge.control).toHaveBeenNthCalledWith(1, 'pause', undefined);
      expect(bridge.control).toHaveBeenNthCalledWith(2, 'cancel', id);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
