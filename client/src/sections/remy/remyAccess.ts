import { useEffect, useState } from 'react';

/** The AI page asks only for access, not progress. The public demo never
 * calls a real private endpoint. No desktop poll is triggered here. */
export function useRemyAvailability() {
  const [available, setAvailable] = useState<boolean | null>(import.meta.env.VITE_DEMO === 'true' ? false : null);
  useEffect(() => {
    if (import.meta.env.VITE_DEMO === 'true') return;
    const controller = new AbortController();
    queueMicrotask(() => {
      if (controller.signal.aborted) return;
      void fetch('/api/remy/available', { cache: 'no-store', signal: controller.signal })
        .then(async (response) => response.ok && (await response.json()).available === true)
        .then((allowed) => { if (!controller.signal.aborted) setAvailable(allowed); })
        .catch(() => { if (!controller.signal.aborted) setAvailable(false); });
    });
    return () => controller.abort();
  }, []);
  return available;
}
