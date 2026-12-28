import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { z } from 'zod';
import { ProviderScheduler, type Provider } from './scheduler.js';
import { mirrorWidget } from './widgetMirror.js';

it('keeps source timestamps and hydrates the last reading when the desktop is unavailable', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'dashboard-widget-mirror-'));
  const localFetch = vi.fn(async () => 'local');
  const provider: Provider<string> = {
    id: 'example',
    schema: z.string(),
    refreshMs: 1000,
    timeoutMs: 1000,
    isConfigured: () => false,
    fetch: localFetch,
  };
  const fetchedAt = '2026-12-09T22:00:00.000Z';
  const upstream = vi.fn()
    .mockResolvedValueOnce(new Response(JSON.stringify({
      id: provider.id, data: 'remote', status: 'stale', fetchedAt,
    })))
    .mockRejectedValue(new Error('offline'));
  vi.stubGlobal('fetch', upstream);

  const scheduler = new ProviderScheduler();
  const restarted = new ProviderScheduler();
  try {
    scheduler.register(mirrorWidget(provider, 'https://desktop.example', directory));
    await scheduler.refresh(provider.id);
    expect(scheduler.getEnvelope(provider.id)).toMatchObject({ data: 'remote', status: 'stale', fetchedAt });
    expect(localFetch).not.toHaveBeenCalled();

    restarted.register(mirrorWidget(provider, 'https://desktop.example', directory));
    const settled = new Promise<void>((resolve) => restarted.onSettled(() => resolve()));
    restarted.start();
    await settled;
    expect(restarted.getEnvelope(provider.id)).toMatchObject({ data: 'remote', status: 'stale', fetchedAt });
  } finally {
    restarted.stop();
    vi.unstubAllGlobals();
    await rm(directory, { recursive: true, force: true });
  }
});

it('selects the newest usable AI reading and keeps working when either source is unavailable', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'dashboard-widget-mirror-'));
  const provider: Provider<{ available: boolean; host: string }> = {
    id: 'ai-usage-codex',
    schema: z.object({ available: z.boolean(), host: z.string() }),
    refreshMs: 1000,
    timeoutMs: 1000,
    isConfigured: () => false,
    fetch: async () => ({ available: false, host: 'local' }),
  };
  function response(available: boolean, host: string, fetchedAt: string) {
    return new Response(JSON.stringify({ id: provider.id, data: { available, host }, status: 'ready', fetchedAt }));
  }
  const upstream = vi.fn(async (url: URL) => url.hostname === 'mac.example'
    ? response(true, 'Mac', '2026-12-09T22:00:00.000Z')
    : response(false, 'PC', '2026-12-09T22:01:00.000Z'));
  vi.stubGlobal('fetch', upstream);

  const scheduler = new ProviderScheduler();
  try {
    scheduler.register(mirrorWidget(provider, ['https://pc.example', 'https://mac.example'], directory));
    await scheduler.refresh(provider.id);
    expect(scheduler.getEnvelope(provider.id)).toMatchObject({ data: { host: 'Mac' }, status: 'ready' });

    upstream.mockImplementation(async (url) => {
      if (url.hostname === 'mac.example') throw new Error('offline');
      return response(true, 'PC', '2026-12-09T22:02:00.000Z');
    });
    await scheduler.refresh(provider.id);
    expect(scheduler.getEnvelope(provider.id)).toMatchObject({ data: { host: 'PC' }, status: 'ready' });
  } finally {
    vi.unstubAllGlobals();
    await rm(directory, { recursive: true, force: true });
  }
});

it('polls only Claude mirror caches every minute and backs off each failed host without invoking providers', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'dashboard-claude-fast-mirror-'));
  const provider: Provider<{ available: boolean; host: string }> = {
    id: 'ai-usage-claude', schema: z.object({ available: z.boolean(), host: z.string() }),
    refreshMs: 15 * 60_000, timeoutMs: 40_000, isConfigured: () => true,
    fetch: vi.fn(async () => ({ available: false, host: 'local' })),
  };
  let now = Date.parse('2026-12-27T02:00:00Z');
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
  const upstream = vi.fn(async (url: URL, options: RequestInit) => {
    expect(options.method).toBe('GET');
    expect(url.pathname).toBe('/api/widgets/ai-usage-claude');
    if (url.hostname === 'mac.example') throw new Error('offline');
    return new Response(JSON.stringify({ id: provider.id, status: 'ready', fetchedAt: new Date(now).toISOString(), data: { available: true, host: 'PC' } }));
  });
  vi.stubGlobal('fetch', upstream);
  try {
    const mirror = mirrorWidget(provider, ['https://pc.example', 'https://mac.example'], directory);
    expect(mirror.refreshMs).toBe(60_000);
    const signal = new AbortController().signal;
    await mirror.fetchSnapshot!(signal);
    now += 60_000;
    await mirror.fetchSnapshot!(signal);
    expect(upstream.mock.calls.map(([url]) => url.hostname)).toEqual(['pc.example', 'mac.example', 'pc.example']);
    now += 60_000;
    await mirror.fetchSnapshot!(signal);
    expect(upstream.mock.calls.map(([url]) => url.hostname)).toEqual(['pc.example', 'mac.example', 'pc.example', 'pc.example', 'mac.example']);
    expect(provider.fetch).not.toHaveBeenCalled();
    expect(mirrorWidget({ ...provider, id: 'ai-usage-codex' }, 'https://pc.example', directory).refreshMs).toBe(15 * 60_000);
  } finally {
    vi.unstubAllGlobals(); clock.mockRestore();
    await rm(directory, { recursive: true, force: true });
  }
});


it('forwards only an explicit Claude refresh to one reachable source; uses its real observation time', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'dashboard-claude-live-mirror-'));
  const provider: Provider<{ available: boolean; asOf: string; host: string }> = {
    id: 'ai-usage-claude', schema: z.object({ available: z.boolean(), asOf: z.string(), host: z.string() }),
    refreshMs: 900_000, timeoutMs: 40_000, isConfigured: () => true,
    fetch: vi.fn(async () => ({ available: false, asOf: '', host: 'local' })),
  };
  const old = '2026-12-28T21:00:00.000Z', recent = '2026-12-28T22:00:00.000Z', fresh = '2026-12-28T22:05:00.000Z';
  const upstream = vi.fn(async (url: URL, options: RequestInit) => {
    const manual = options.method === 'POST';
    if (manual) expect(url.pathname).toBe('/api/widgets/ai-usage-claude/refresh');
    const mac = url.hostname === 'mac.example';
    return new Response(JSON.stringify({
      id: provider.id, status: mac || manual ? 'ready' : 'stale', fetchedAt: fresh,
      data: { available: true, asOf: manual ? fresh : mac ? old : recent, host: mac ? 'Mac' : 'PC' },
    }));
  });
  vi.stubGlobal('fetch', upstream);
  const scheduler = new ProviderScheduler();
  try {
    scheduler.register(mirrorWidget(provider, ['https://pc.example', 'https://mac.example'], directory));
    await scheduler.refresh(provider.id);
    expect(scheduler.getEnvelope(provider.id)).toMatchObject({ data: { host: 'PC', asOf: recent }, status: 'stale' });
    expect(upstream.mock.calls.map(([, options]) => options.method)).toEqual(['GET', 'GET']);
    await scheduler.refresh(provider.id, true);
    expect(upstream.mock.calls.filter(([, options]) => options.method === 'POST').map(([url]) => url.hostname))
      .toEqual(['pc.example']);
    expect(scheduler.getEnvelope(provider.id)).toMatchObject({ data: { host: 'PC', asOf: fresh }, status: 'ready' });
    // A failed re-read of the same observation stays stale rather than retaining
    // the old 'ready' label just because it is the selected cache.
    upstream.mockImplementation(async (url, options) => new Response(JSON.stringify({
      id: provider.id, status: options.method === 'POST' ? 'stale' : 'ready', fetchedAt: fresh,
      data: { available: true, asOf: url.hostname === 'pc.example' ? fresh : old, host: url.hostname === 'pc.example' ? 'PC' : 'Mac' },
    })));
    await scheduler.refresh(provider.id, true);
    expect(scheduler.getEnvelope(provider.id)).toMatchObject({ data: { host: 'PC', asOf: fresh }, status: 'stale' });
  } finally {
    vi.unstubAllGlobals();
    await rm(directory, { recursive: true, force: true });
  }
});
