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
