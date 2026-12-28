import { createContext, useContext, useEffect, useState } from 'react';

export const RemyAccessContext = createContext<boolean | null>(null);
export const useRemyAccess = () => useContext(RemyAccessContext);

/** The overview asks only for access, not progress. The public demo never
 * calls a real private endpoint. No desktop poll is triggered here. */
export function useRemyAvailability() {
  const [available, setAvailable] = useState<boolean | null>(import.meta.env.VITE_DEMO === 'true' ? false : null);
  useEffect(() => {
    if (import.meta.env.VITE_DEMO === 'true') return;
    const controller = new AbortController();
    void fetch('/api/remy/available', { cache: 'no-store', signal: controller.signal })
      .then(async (response) => response.ok && (await response.json()).available === true)
      .then((allowed) => { if (!controller.signal.aborted) setAvailable(allowed); })
      .catch(() => { if (!controller.signal.aborted) setAvailable(false); });
    return () => controller.abort();
  }, []);
  return available;
}
