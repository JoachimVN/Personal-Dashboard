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
