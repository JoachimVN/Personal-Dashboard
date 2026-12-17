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
        setAvailable(data.canHost);
      } catch {
        if (!controller.signal.aborted) setAvailable(false);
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

  const job = state?.job;
  const canStop = (job?.phase === 'ready' || job?.phase === 'failed') && job.canStop;
  const activeWorld = job && 'worldId' in job && (job.phase !== 'failed' || canStop) ? job.worldId : undefined;
  const busy = Boolean(job && !['idle', 'ready', 'failed', 'game-open', 'in-game'].includes(job.phase));
  const worlds = state?.worlds ?? [];
  const selected = activeWorld
    ?? worlds.find((world) => world.id === selectedId)?.id
    ?? worlds.find((world) => world.name.toLowerCase() === 'trekant')?.id
    ?? worlds[0]?.id
    ?? '';
  const code = job?.phase === 'ready' && available ? job.code : '';
  const jobLabel = job?.phase === 'failed' && job.reason ? FAILURE_LABEL[job.reason] : job && PHASE_LABEL[job.phase];

  async function requestSession(action: 'host' | 'stop') {
    if (!selected) return;
    setSubmitting(action);
    setError(null);
    setCopiedCode('');
    try {
      const response = await fetch(`/api/palworld/${action}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ worldId: selected, confirm: action }),
      });
      if (!response.ok) throw new Error('The Palworld host is unavailable');
      const data = palworldHostResponseSchema.parse(await response.json());
      setState(data);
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
          {!worlds.length && <option value="">{available === null ? 'Loading worlds…' : 'No worlds available'}</option>}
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
            disabled={!selected || !available || Boolean(submitting) || busy}
            onClick={() => void requestSession('host')}
          >
            {job?.phase === 'in-game' ? 'Get invite code' : 'Host Palworld'}
          </button>
        )}
      </div>
      {code && <p className="mt-3 select-all font-mono text-lg tracking-wider" aria-label="Invite code">{code}</p>}
      <div className="mt-2 flex flex-wrap items-center justify-between gap-x-3">
        <p role="status" className="text-xs text-ink-muted empty:hidden">
          {available === false ? 'Palworld hosting is unavailable.' : submitting ? 'Sending request…' : jobLabel}
        </p>
        {canStop && available && (
          <button type="button" className="min-h-11 px-1 text-xs font-semibold text-ink-muted hover:text-ink" disabled={Boolean(submitting)} onClick={() => void requestSession('stop')}>
            Save and end
          </button>
        )}
      </div>
      {error && <p role="alert" className="mt-2 text-xs text-ink-muted">{error}</p>}
    </section>
  );
}
