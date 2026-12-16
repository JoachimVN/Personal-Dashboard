import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type { Provider, ProviderSnapshot } from './scheduler.js';

const upstreamEnvelope = z.object({
  id: z.string(),
  status: z.enum(['ready', 'stale']),
  data: z.unknown(),
  fetchedAt: z.iso.datetime(),
});

/** Read trusted upstream dashboards without copying their integration credentials. */
export function mirrorWidget<T>(provider: Provider<T>, origins: string | readonly string[], directory: string): Provider<T> {
  const file = path.join(directory, `${provider.id}.json`);
  const urls = (typeof origins === 'string' ? [origins] : origins)
    .map((origin) => new URL(`/api/widgets/${encodeURIComponent(provider.id)}`, origin));
  const multiple = urls.length > 1;
  let cached: ProviderSnapshot<T> | undefined;

  function parseSnapshot(value: unknown): ProviderSnapshot<T> {
    const envelope = upstreamEnvelope.parse(value);
    if (envelope.id !== provider.id) throw new Error('Unexpected upstream widget');
    return {
      data: provider.schema.parse(envelope.data),
      fetchedAt: new Date(envelope.fetchedAt),
      status: envelope.status,
    };
  }

  function hasReading(snapshot: ProviderSnapshot<T>): boolean {
    const data = snapshot.data;
    return !(multiple && provider.id.startsWith('ai-usage-') && typeof data === 'object'
      && data !== null && 'available' in data && data.available === false);
  }

  function quality(snapshot: ProviderSnapshot<T>): number {
    return Number(hasReading(snapshot)) * 2 + Number(snapshot.status === 'ready');
  }

  return {
    ...provider,
    isConfigured: () => true,
    refreshMs: Math.max(provider.refreshMs, 60_000),
    timeoutMs: 10_000,
    nextRefreshMs: undefined,
    async loadCached() {
      try {
        cached = parseSnapshot(JSON.parse(await readFile(file, 'utf8')));
        return cached;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
        throw error;
      }
    },
    async fetchSnapshot(signal) {
      // Reserve time for the usable response when another host takes too long to answer.
      const upstreamSignal = multiple ? AbortSignal.any([signal, AbortSignal.timeout(4_000)]) : signal;
      const results = await Promise.allSettled(urls.map(async (url) => {
        const response = await fetch(url, { signal: upstreamSignal, redirect: 'error' });
        if (!response.ok) throw new Error(`Upstream widget returned HTTP ${response.status}`);
        return parseSnapshot(await response.json());
      }));
      const candidates = results.flatMap((result) => result.status === 'fulfilled' ? [result.value] : []);
      candidates.sort((a, b) => quality(b) - quality(a) || b.fetchedAt.getTime() - a.fetchedAt.getTime());
      const snapshot = candidates[0];
      if (!snapshot) throw new Error('No upstream dashboard returned a widget snapshot');

      if (cached && ((hasReading(cached) && !hasReading(snapshot))
        || (hasReading(cached) === hasReading(snapshot) && snapshot.fetchedAt < cached.fetchedAt))) {
        return { ...cached, status: 'stale' };
      }
      if (snapshot.fetchedAt.getTime() !== cached?.fetchedAt.getTime()) {
        try {
          await mkdir(directory, { recursive: true, mode: 0o700 });
          const temporary = `${file}.tmp`;
          await writeFile(temporary, JSON.stringify({
            id: provider.id,
            data: snapshot.data,
            status: snapshot.status,
            fetchedAt: snapshot.fetchedAt.toISOString(),
          }), { mode: 0o600 });
          await rename(temporary, file);
        } catch {
          console.warn(`[${provider.id}] could not save mirrored widget data`);
        }
      }
      cached = snapshot;
      return snapshot;
    },
  };
}
