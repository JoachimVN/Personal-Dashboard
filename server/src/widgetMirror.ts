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
  // A mirrored Claude widget reads upstream cached JSON, never invokes the
  // provider's quota probe. Poll that cache independently so two 15-minute
  // schedules cannot add another full refresh interval of delay.
  const fastClaudeMirror = provider.id === 'ai-usage-claude';
  const failedSources = new Map<string, { failures: number; retryAt: number }>();
  const cachePollMs = 60_000;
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
    return !((multiple || fastClaudeMirror) && provider.id.startsWith('ai-usage-') && typeof data === 'object'
      && data !== null && 'available' in data && data.available === false);
  }

  function quality(snapshot: ProviderSnapshot<T>): number {
    return Number(hasReading(snapshot)) * 2 + Number(snapshot.status === 'ready');
  }

  // Claude's actual account observation can predate the upstream scheduler's
  // envelope. Prefer the newer reported quota rather than an old 'ready' cache.
  function observationTime(snapshot: ProviderSnapshot<T>): number {
    if (fastClaudeMirror && typeof snapshot.data === 'object' && snapshot.data !== null
      && 'asOf' in snapshot.data && typeof snapshot.data.asOf === 'string') {
      const captured = Date.parse(snapshot.data.asOf);
      if (Number.isFinite(captured)) return captured;
    }
    return snapshot.fetchedAt.getTime();
  }

  function hasAccountObservation(snapshot: ProviderSnapshot<T>): boolean {
    return typeof snapshot.data === 'object' && snapshot.data !== null && 'asOf' in snapshot.data
      && typeof snapshot.data.asOf === 'string' && Number.isFinite(Date.parse(snapshot.data.asOf));
  }

  function compare(a: ProviderSnapshot<T>, b: ProviderSnapshot<T>): number {
    if (!fastClaudeMirror) return quality(b) - quality(a) || b.fetchedAt.getTime() - a.fetchedAt.getTime();
    return Number(hasReading(b)) - Number(hasReading(a))
      || Number(hasAccountObservation(b)) - Number(hasAccountObservation(a))
      || observationTime(b) - observationTime(a)
      || quality(b) - quality(a);
  }

  return {
    ...provider,
    isConfigured: () => true,
    refreshMs: fastClaudeMirror ? cachePollMs : Math.max(provider.refreshMs, 60_000),
    timeoutMs: fastClaudeMirror ? Math.max(10_000, provider.timeoutMs + 5_000) : 10_000,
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
    async fetchSnapshot(signal, force = false) {
      // Reserve time for the usable response when another host takes too long to answer.
      const upstreamSignal = multiple ? AbortSignal.any([signal, AbortSignal.timeout(4_000)]) : signal;
      const eligibleUrls = fastClaudeMirror && !force
        ? urls.filter(url => (failedSources.get(url.href)?.retryAt ?? 0) <= Date.now())
        : urls;
      const results = await Promise.allSettled(eligibleUrls.map(async (url) => {
        try {
          // Explicit GET: this endpoint returns the upstream scheduler cache;
          // it is not the separate POST /refresh provider-probe endpoint.
          const response = await fetch(url, { method: 'GET', signal: upstreamSignal, redirect: 'error' });
          if (!response.ok) throw new Error(`Upstream widget returned HTTP ${response.status}`);
          const snapshot = parseSnapshot(await response.json());
          failedSources.delete(url.href);
          return { url, snapshot };
        } catch (error) {
          if (fastClaudeMirror) {
            const failures = (failedSources.get(url.href)?.failures ?? 0) + 1;
            // Retry unavailable hosts less frequently, but continue polling a
            // healthy peer every minute. Bounded to at most 15 minutes.
            failedSources.set(url.href, {
              failures, retryAt: Date.now() + Math.min(15 * cachePollMs, cachePollMs * 2 ** Math.min(failures, 4)),
            });
          }
          throw error;
        }
      }));
      const candidates = results.flatMap((result) => result.status === 'fulfilled' ? [result.value] : []);
      candidates.sort((a, b) => compare(a.snapshot, b.snapshot));
      const selected = candidates[0];
      let snapshot = selected?.snapshot;
      // An explicit Claude Refresh from the Pi is a real user-initiated refresh
      // on one reachable desktop, not another read of the same stale JSON.
      // Regular minute polls remain GET-only; never probe every source at once.
      if (fastClaudeMirror && force && selected) {
        try {
          const refreshUrl = new URL(selected.url);
          refreshUrl.pathname += '/refresh';
          const response = await fetch(refreshUrl, { method: 'POST', signal, redirect: 'error' });
          if (!response.ok) throw new Error(`Upstream widget refresh returned HTTP ${response.status}`);
          const refreshed = parseSnapshot(await response.json());
          if (!snapshot || (Number(hasReading(refreshed)) >= Number(hasReading(snapshot))
            && Number(hasAccountObservation(refreshed)) >= Number(hasAccountObservation(snapshot))
            && observationTime(refreshed) >= observationTime(snapshot))) {
            snapshot = refreshed;
          } else {
            snapshot = { ...snapshot, status: 'stale' };
          }
        } catch {
          // Don't claim a manual refresh succeeded if the live probe failed.
          if (snapshot) snapshot = { ...snapshot, status: 'stale' };
        }
      }
      if (!snapshot) {
        if (fastClaudeMirror && cached) return { ...cached, status: 'stale' };
        throw new Error('No upstream dashboard returned a widget snapshot');
      }

      if (cached && ((hasReading(cached) && !hasReading(snapshot))
        || (fastClaudeMirror && hasAccountObservation(cached) && !hasAccountObservation(snapshot))
        || (hasReading(cached) === hasReading(snapshot) && observationTime(snapshot) < observationTime(cached)))) {
        return { ...cached, status: 'stale' };
      }
      if (snapshot.fetchedAt.getTime() !== cached?.fetchedAt.getTime() || snapshot.status !== cached.status) {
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
