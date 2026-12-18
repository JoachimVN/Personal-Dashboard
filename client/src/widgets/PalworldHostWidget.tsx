import { useEffect, useId, useState } from 'react';
import { palworldHostResponseSchema, type PalworldHost } from '@personal-dashboard/shared';

const PHASE_LABEL = {
  idle: '',
  'game-open': 'Palworld is open on the PC without a world loaded.',
  'in-game': 'Open in the game on the PC. Get the invite code to share it.',
  waking: 'Waking the PC…',
  'sign-in': 'Waiting for Windows sign-in…',
  starting: 'Opening the world…',
  stopping: 'Saving the world and ending the session…',
  ready: 'Your friends can join.',
  failed: 'Palworld couldn’t open the world. Try again.',
} as const;

const FAILURE_LABEL = {
  'request-expired': 'The request expired. Try hosting again.',
  'already-running': 'Palworld is already open. Bring its title screen or world picker to the foreground to host.',
  'launch-timeout': 'Steam did not open Palworld. Check the Steam window.',
  'screen-unrecognized': 'The Palworld menu could not be verified. The automation stopped.',
  'input-interrupted': 'Windows input or a focus change interrupted hosting. The world may still be open.',
  'invite-unreadable': 'The invite code could not be read. Check the game in Moonlight.',
  'world-ambiguous': 'The selected world could not be identified uniquely.',
  'worker-error': 'The Windows hosting task could not run.',
  'unsafe-spawn': 'The host character is taking temperature damage. Save and end the session.',
  'stop-unverified': 'Couldn’t confirm that Palworld saved and returned to title. Check it in Moonlight.',
} as const;

const BUTTON = 'min-h-11 rounded-lg border border-card-border px-4 text-sm font-semibold';

export function PalworldHostWidget() {
  const titleId = useId();
  const selectId = useId();
  const [state, setState] = useState<PalworldHost | null>(null);
  const [available, setAvailable] = useState<boolean | null>(null);
  const [reachable, setReachable] = useState(false);
  const [lastCodes, setLastCodes] = useState<Record<string, string>>({});
  const [selectedId, setSelectedId] = useState('');
  const [submitting, setSubmitting] = useState<'host' | 'stop' | null>(null);
  const [copiedCode, setCopiedCode] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (submitting) return;
    const controller = new AbortController();
    let polling = false;

    async function poll() {
      if (polling || document.visibilityState === 'hidden') return;
      polling = true;
      try {
        const response = await fetch('/api/palworld', { signal: controller.signal });
        if (!response.ok) throw new Error('The Palworld host is unavailable');
        const data = palworldHostResponseSchema.parse(await response.json());
        if (controller.signal.aborted) return;
        setState(data);
        setReachable(true);
        setAvailable(data.canHost);
      } catch {
        if (!controller.signal.aborted) { setAvailable(false); setReachable(false); }
      } finally {
        polling = false;
      }
    }

    void poll();
    const timer = window.setInterval(poll, 6_000);
    document.addEventListener('visibilitychange', poll);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', poll);
    };
  }, [submitting]);

  const job = reachable ? state?.job : undefined;
  const canStop = (job?.phase === 'ready' || job?.phase === 'failed') && job.canStop;
  const activeWorld = job && 'worldId' in job && (job.phase !== 'failed' || canStop) ? job.worldId : undefined;
  const busy = Boolean(job && !['idle', 'ready', 'failed', 'game-open', 'in-game'].includes(job.phase));
  const worlds = state?.worlds ?? [];
  const selected = activeWorld
    ?? worlds.find((world) => world.id === selectedId)?.id
    ?? worlds.find((world) => world.name.toLowerCase() === 'trekant')?.id
    ?? worlds[0]?.id
    ?? '';
  const known = worlds.some((world) => world.id === selected);
  const code = job?.phase === 'ready' ? job.code : '';
  const session = job && 'session' in job ? job.session : undefined;
  const jobLabel = (job?.phase === 'failed' || job?.phase === 'in-game') && job.reason
    ? FAILURE_LABEL[job.reason] : job && PHASE_LABEL[job.phase];
  const [now, setNow] = useState(Date.now);

  useEffect(() => {
    if (!session) return;
    const tick = () => { if (document.visibilityState !== 'hidden') setNow(Date.now()); };
    tick();
    const timer = window.setInterval(tick, 1_000);
    return () => window.clearInterval(timer);
  }, [session]);

  useEffect(() => {
    if (activeWorld && code) setLastCodes((previous) => previous[activeWorld] === code ? previous : { ...previous, [activeWorld]: code });
  }, [activeWorld, code]);

  const elapsed = session ? Math.max(0, Math.floor(now / 1_000 - session.started_at)) : 0;
  const uptime = [Math.floor(elapsed / 3600), Math.floor(elapsed / 60) % 60, elapsed % 60]
    .map((value) => String(value).padStart(2, '0')).join(':');

  async function requestSession(action: 'host' | 'stop') {
    if (!selected) return;
    setSubmitting(action);
    setError(null);
    setCopiedCode('');
    try {
      const response = await fetch(`/api/palworld/${action}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ worldId: selected, confirm: action === 'host' && job?.phase === 'in-game' ? 'invite' : action }),
      });
      if (!response.ok) throw new Error('The Palworld host is unavailable');
      const data = palworldHostResponseSchema.parse(await response.json());
      setState(data);
      setReachable(true);
      setAvailable(data.canHost);
    } catch {
      setError(action === 'host' ? 'Couldn’t request a Palworld session.' : 'Couldn’t request a save and exit.');
    } finally {
      setSubmitting(null);
    }
  }

  async function copyInvite() {
    try {
      await navigator.clipboard.writeText(code);
      setCopiedCode(code);
      setError(null);
    } catch {
      setError('Select the invite code to copy it manually.');
    }
  }

  return (
    <section aria-labelledby={titleId} className="rounded-[0.875rem] border border-card-border bg-[light-dark(#fafaf8,#151719)] p-4 sm:p-5">
      <h2 id={titleId} className="text-[15px] font-semibold">Palworld</h2>
      <div className="mt-3 flex flex-wrap gap-2">
        <label htmlFor={selectId} className="sr-only">World</label>
        <select
          id={selectId}
          className="min-h-11 min-w-32 flex-1 rounded-lg border border-card-border bg-canvas px-3 text-sm"
          value={selected}
          onChange={(event) => setSelectedId(event.target.value)}
          disabled={!worlds.length || Boolean(submitting) || Boolean(activeWorld)}
        >
          {activeWorld && !known && <option value={activeWorld}>Open in Palworld</option>}
          {!activeWorld && !worlds.length && <option value="">{available === null ? 'Loading worlds…' : 'No worlds available'}</option>}
          {worlds.map((world) => <option key={world.id} value={world.id}>{world.name}</option>)}
        </select>
        {code ? (
          <button type="button" className={`${BUTTON} bg-ink text-canvas`} onClick={() => void copyInvite()}>
            {copiedCode === code ? 'Copied' : 'Copy invite code'}
          </button>
        ) : (
          <button
            type="button"
            className={`${BUTTON} bg-ink text-canvas disabled:bg-track disabled:text-ink-muted`}
            disabled={!known || !available || Boolean(submitting) || busy}
            onClick={() => void requestSession('host')}
          >
            {job?.phase === 'in-game' ? 'Get invite code' : 'Host Palworld'}
          </button>
        )}
      </div>
      {code && <p className="mt-3 select-all font-mono text-lg tracking-wider" aria-label="Invite code">{code}</p>}
      {!code && lastCodes[selected] && <p className="mt-3 text-xs text-ink-muted">Last seen code <span className="font-mono">{lastCodes[selected]}</span></p>}
      <div className="mt-2 flex flex-wrap items-center justify-between gap-x-3">
        <p role="status" className="text-xs text-ink-muted empty:hidden">
          {submitting ? 'Sending request…' : jobLabel || (available === false ? 'The hosting controls are unavailable.' : '')}
        </p>
        {canStop && available && (
          <button type="button" className="min-h-11 px-1 text-xs font-semibold text-ink-muted hover:text-ink" disabled={Boolean(submitting)} onClick={() => void requestSession('stop')}>
            Save and end
          </button>
        )}
      </div>
      {session && (
        <div className="mt-3 border-t border-card-border pt-3 text-xs">
          <p className="flex justify-between gap-2"><span>Session uptime</span><strong className="tabular-nums">{uptime}</strong></p>
          <p className="mt-2 text-ink-muted">
            {session.players.length ? `Online at the latest autosave · ${session.players.map(({ name }) => name).join(', ')}`
              : 'Waiting for a recent player autosave.'}
          </p>
          {session.events.length > 0 && (
            <details className="mt-2">
              <summary className="cursor-pointer">Session activity</summary>
              <ul className="mt-1 space-y-1 text-ink-muted">
                {session.events.map(({ player, name, kind, at }) => (
                  <li key={`${player}-${kind}-${at}`}>
                    {new Date(at * 1_000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} · {name} {kind}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}
      {error && <p role="alert" className="mt-2 text-xs text-ink-muted">{error}</p>}
    </section>
  );
}
