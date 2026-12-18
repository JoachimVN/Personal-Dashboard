import { useEffect, useId, useState } from 'react';
import { palworldHostResponseSchema, type PalworldHost } from '@personal-dashboard/shared';

const PHASE_LABEL = {
  idle: '',
  'game-open': 'Palworld running · no local world detected',
  'in-game': 'Open in-game',
  waking: 'Waking the PC…',
  'sign-in': 'Waiting for Windows sign-in…',
  starting: 'Opening the world…',
  stopping: 'Saving the world and ending the session…',
  ready: 'Open in-game',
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

const BUTTON = 'min-h-11 border border-card-border px-4 text-sm font-semibold';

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
  const [armedStop, setArmedStop] = useState('');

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
  const tracking = Boolean(session);
  const stopKey = activeWorld ? `${activeWorld}/${session?.id ?? ''}` : '';
  const jobLabel = (job?.phase === 'failed' || job?.phase === 'in-game') && job.reason
    ? FAILURE_LABEL[job.reason] : job?.phase === 'ready' && canStop ? 'Hosting' : job && PHASE_LABEL[job.phase];
  const [now, setNow] = useState(Date.now);

  useEffect(() => {
    if (!tracking) return;
    const tick = () => { if (document.visibilityState !== 'hidden') setNow(Date.now()); };
    tick();
    const timer = window.setInterval(tick, 1_000);
    return () => window.clearInterval(timer);
  }, [tracking]);

  useEffect(() => {
    if (!armedStop) return;
    const timer = window.setTimeout(() => setArmedStop(''), 4_000);
    return () => window.clearTimeout(timer);
  }, [armedStop]);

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
    setArmedStop('');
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
    <section aria-labelledby={titleId} className="border-y border-card-border bg-[light-dark(#fafaf8,#151719)] p-4 sm:p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 id={titleId} className="text-[15px] font-semibold">Palworld</h2>
        <p role="status" className="text-xs text-ink-muted empty:hidden">
          {submitting ? 'Sending request…' : jobLabel || (available === false ? 'Hosting controls unavailable' : '')}
        </p>
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        <label htmlFor={selectId} className="sr-only">World</label>
        <select
          id={selectId}
          className="min-h-11 min-w-32 flex-1 border border-card-border bg-canvas px-3 text-sm"
          value={selected}
          onChange={(event) => setSelectedId(event.target.value)}
          disabled={!worlds.length || Boolean(submitting) || Boolean(activeWorld)}
        >
          {activeWorld && !known && <option value={activeWorld}>Open in Palworld</option>}
          {!activeWorld && !worlds.length && <option value="">{available === null ? 'Loading worlds…' : 'No worlds available'}</option>}
          {worlds.map((world) => <option key={world.id} value={world.id}>{world.name}</option>)}
        </select>
        {!code && (
          <button
            type="button"
            className={`${BUTTON} bg-ink text-canvas disabled:bg-track disabled:text-ink-muted`}
            disabled={(!known && job?.phase !== 'in-game') || !available || Boolean(submitting) || busy}
            onClick={() => void requestSession('host')}
          >
            {job?.phase === 'in-game' ? 'Get invite code' : 'Host Palworld'}
          </button>
        )}
      </div>
      {(code || session || (canStop && available)) && (
        <div className="mt-3 flex flex-wrap items-end gap-x-4 gap-y-2 border-t border-card-border pt-3">
          {code && (
            <div className="min-w-0">
              <div className="text-xs text-ink-muted">Invite code</div>
              <div className="flex flex-wrap items-center gap-x-2">
                <strong className="select-all break-all font-mono text-lg tracking-wider">{code}</strong>
                <button type="button" aria-label="Copy invite code" className="min-h-11 px-2 text-xs font-semibold hover:underline" onClick={() => void copyInvite()}>
                  {copiedCode === code ? 'Copied' : 'Copy'}
                </button>
              </div>
            </div>
          )}
          {session && (
            <div>
              <div className="text-xs text-ink-muted">Uptime</div>
              <strong className="flex min-h-11 items-center font-mono text-lg tabular-nums">{uptime}</strong>
            </div>
          )}
          {canStop && available && (
            <button type="button" className="ml-auto min-h-11 px-1 text-xs font-semibold hover:underline" disabled={Boolean(submitting)}
              onClick={() => armedStop === stopKey ? void requestSession('stop') : setArmedStop(stopKey)}>
              {armedStop === stopKey ? 'End for everyone?' : 'Save and end'}
            </button>
          )}
        </div>
      )}
      {!code && lastCodes[selected] && <p className="mt-3 text-xs text-ink-muted">Last seen code <span className="font-mono">{lastCodes[selected]}</span></p>}
      {session && (
        <div className="mt-3 text-xs">
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 border-l-2 border-card-border bg-canvas px-2 py-1.5">
            <h3 className="font-semibold">Player list</h3>
            <span className="text-ink-muted">{session.saved_at === null ? 'Awaiting first autosave' : `${session.players.length} online · ${timeLabel(session.saved_at)}`}</span>
          </div>
          <ul className="divide-y divide-card-border">
            {session.players.map(({ id, name }) => <li key={id} className="break-all px-2 py-1.5">{name}</li>)}
          </ul>
          {session.events.length > 0 && (
            <details className="mt-2 border-t border-card-border py-2">
              <summary className="cursor-pointer font-semibold">Session activity</summary>
              <ul className="mt-1 divide-y divide-card-border">
                {session.events.map(({ player, name, kind, at }) => (
                  <li key={`${player}-${kind}-${at}`} className="grid grid-cols-[8ch_minmax(0,1fr)_5ch] gap-2 py-1.5">
                    <time className="text-ink-muted" dateTime={new Date(at * 1_000).toISOString()}>{timeLabel(at)}</time>
                    <span className="break-all">{name}</span><span className="text-right text-ink-muted">{kind === 'joined' ? 'Joined' : 'Left'}</span>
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

function timeLabel(seconds: number) {
  return new Date(seconds * 1_000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}
