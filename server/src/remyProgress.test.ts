import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { request } from 'node:http';
import express from 'express';
import { describe, expect, it, vi } from 'vitest';
import type { PcRunner } from './providers/pcControl.js';
import { parseRemyAccess, createRemyProgressRouter, RemyProgressCache, remyProgressCommand } from './remyProgress.js';
import { remySnapshotSchema, type RemySnapshot } from '@personal-dashboard/shared';

const access = { ownerLogin: 'owner@example.com', serveHost: 'pi.example.ts.net' };
const ownerHeaders = { Host: access.serveHost, 'Tailscale-User-Login': access.ownerLogin };
const config = { pcControl: { kind: 'local' as const, command: '/test/pc' }, host: '127.0.0.1' };
const settings = { REMY_PROGRESS_ENABLED: '1', CODEX_RECOVERY_OWNER_LOGIN: access.ownerLogin, CODEX_RECOVERY_SERVE_HOST: access.serveHost };
const fixed = Date.parse('2026-12-29T01:00:00.000Z');
const snapshot = (at = fixed): RemySnapshot => ({ version: 1, observedAt: new Date(at).toISOString(),
  handoffs: [{ id: 'a'.repeat(24), at: null, date: '2026-12-29', from: 'Remy', to: ['Claude'], topic: 'Source ready', askedForReply: true }],
  nativeCopies: [1], proofs: [{ id: 'b'.repeat(24), kind: 'fixture-passed', label: 'fire fans', at: new Date(at).toISOString() }], partial: false,
});
const response = (s = snapshot()) => ({ code: 0, stdout: `\n${JSON.stringify(s)}\n` });

async function withCache(check: (cachePath: string) => Promise<void>) {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'pd-remy-test-'));
  try { await check(path.join(folder, 'last.json')); }
  finally { await rm(folder, { recursive: true, force: true }); }
}

async function withRouter(cache: RemyProgressCache | undefined, enabled: boolean, check: (url: string) => Promise<void>) {
  const app = express();
  app.use('/api/remy', createRemyProgressRouter(enabled ? access : undefined, cache));
  const server = app.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    await check(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/remy`);
  } finally { await new Promise<void>((resolve) => server.close(() => resolve())); }
}

// Node fetch normalizes the Host header. Raw HTTP lets the test exercise the
// exact host + injected Serve identity boundary without weakening production.
function read(url: string, options: { method?: string; headers?: Record<string, string> } = {}): Promise<Response> {
  return new Promise((resolve, reject) => {
    const req = request(url, options, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('error', reject);
      res.on('end', () => resolve(new Response(Buffer.concat(chunks), {
        status: res.statusCode, headers: { 'cache-control': String(res.headers['cache-control'] ?? '') },
      })));
    });
    req.on('error', reject);
    req.end();
  });
}

describe('private Remy project evidence', () => {
  it('requires explicit Pi-only loopback access with an exact private Serve identity and host', () => {
    expect(parseRemyAccess(config, settings, 'linux')).toEqual(access);
    expect(parseRemyAccess(config, { ...settings, REMY_PROGRESS_ENABLED: '0' }, 'linux')).toBeUndefined();
    expect(parseRemyAccess(config, settings, 'win32')).toBeUndefined();
    expect(parseRemyAccess({ ...config, host: '0.0.0.0' }, settings, 'linux')).toBeUndefined();
    expect(parseRemyAccess({ ...config, pcControl: undefined }, settings, 'linux')).toBeUndefined();
    expect(parseRemyAccess(config, { ...settings, CODEX_RECOVERY_SERVE_HOST: 'public.test' }, 'linux')).toBeUndefined();
    expect(parseRemyAccess(config, { ...settings, CODEX_RECOVERY_OWNER_LOGIN: '' }, 'linux')).toBeUndefined();
  });

  it('does not call the desktop for anonymous, wrong owner, wrong host, disabled or availability requests', async () => {
    await withCache(async (file) => {
      const run = vi.fn<PcRunner>().mockResolvedValue(response());
      const cache = new RemyProgressCache(run, file, () => fixed);
      await withRouter(cache, true, async (url) => {
        const anonymous = await read(url);
        expect(anonymous.status).toBe(403);
        expect(anonymous.headers.get('cache-control')).toBe('no-store');
        expect((await read(`${url}/available`, { headers: { ...ownerHeaders, 'Tailscale-User-Login': 'wrong@example.com' } })).status).toBe(403);
        expect((await read(url, { headers: { ...ownerHeaders, Host: 'other.ts.net' } })).status).toBe(403);
        expect((await read(url, { headers: { ...ownerHeaders, Host: '127.0.0.1' } })).status).toBe(403);
        expect(await (await read(`${url}/available`, { headers: ownerHeaders })).json()).toEqual({ available: true });
        expect((await read(url, { method: 'POST', headers: ownerHeaders })).status).toBe(404);
        expect((await read(`${url}/exec`, { headers: ownerHeaders })).status).toBe(404);
        expect(run).not.toHaveBeenCalled();
        const good = await read(`${url}?path=%2Fprivate%2Fprompts`, { headers: ownerHeaders });
        expect(good.headers.get('cache-control')).toBe('no-store');
        expect(await good.json()).toMatchObject({ freshness: 'fresh', snapshot: snapshot() });
        expect(run).toHaveBeenCalledTimes(1);
        expect(run.mock.calls[0][0]).toEqual(remyProgressCommand());
      });
      await withRouter(cache, false, async (url) => {
        expect((await read(url, { headers: ownerHeaders })).status).toBe(404);
      });
      expect(run).toHaveBeenCalledTimes(1);
    });
  });

  it('coalesces repeated GETs, refreshes only when due, and keeps valid evidence as last-known on failure', async () => {
    await withCache(async (file) => {
      let now = fixed;
      const run = vi.fn<PcRunner>().mockResolvedValueOnce(response()).mockResolvedValueOnce({ code: 3, stdout: '' });
      const cache = new RemyProgressCache(run, file, () => now);
      const results = await Promise.all([cache.get(), cache.get(), cache.get()]);
      expect(results.every((r) => r.freshness === 'fresh')).toBe(true);
      expect(run).toHaveBeenCalledTimes(1);
      expect(remySnapshotSchema.parse(JSON.parse(await readFile(file, 'utf8')))).toEqual(snapshot());
      now += 30_000;
      expect((await cache.get()).freshness).toBe('fresh');
      expect(run).toHaveBeenCalledTimes(1);
      now += 31_000;
      const stale = await cache.get();
      expect(stale).toEqual({ freshness: 'last-known', attemptedAt: new Date(now).toISOString(), snapshot: snapshot() });
      now += 20_000;
      expect((await cache.get()).freshness).toBe('last-known');
      expect(run).toHaveBeenCalledTimes(2);
    });
  });

  it('rejects future, stale and oversized/raw responses; cached disk history is not a live status', async () => {
    await withCache(async (file) => {
      await writeFile(file, JSON.stringify(snapshot()), 'utf8');
      const run = vi.fn<PcRunner>().mockResolvedValue(response(snapshot(fixed - 600_000)));
      const cache = new RemyProgressCache(run, file, () => fixed);
      expect((await cache.get()).freshness).toBe('last-known');
      const bad = vi.fn<PcRunner>().mockResolvedValue({ code: 0, stdout: JSON.stringify({ ...snapshot(), privatePrompt: 'secret' }) });
      const fresh = new RemyProgressCache(bad, file + '.missing', () => fixed);
      expect(await fresh.get()).toMatchObject({ freshness: 'unavailable', snapshot: null });
      const huge = vi.fn<PcRunner>().mockResolvedValue({ code: 0, stdout: 'a'.repeat(30_000) });
      expect((await new RemyProgressCache(huge, file + '.missing', () => fixed).get()).freshness).toBe('unavailable');
      const future = vi.fn<PcRunner>().mockResolvedValue(response(snapshot(fixed + 600_000)));
      expect((await new RemyProgressCache(future, file + '.missing', () => fixed).get()).freshness).toBe('unavailable');
    });
  });

  it('passes an abort deadline to the desktop runner and never retries inside a request', async () => {
    await withCache(async (file) => {
      const run = vi.fn<PcRunner>().mockImplementation(async (_args, signal) => {
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(signal?.aborted).toBe(true);
        return response();
      });
      const cache = new RemyProgressCache(run, file, () => fixed, 5);
      expect((await cache.get()).freshness).toBe('unavailable');
      expect((await cache.get()).freshness).toBe('unavailable');
      expect(run).toHaveBeenCalledTimes(1);
    });
  });
});
