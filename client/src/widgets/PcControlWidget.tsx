import { useEffect, useRef, useState } from 'react';
import type { PcAction, PcControlData, WidgetEnvelope } from '@personal-dashboard/shared';
import { useWidget } from '../useWidget';
import { isWidgetDisabled, WidgetBody } from '../components/WidgetCard';

/** A shutdown still not done after this is most likely blocked by an app with unsaved work. */
const BLOCKED_AFTER_MS = 3 * 60_000;

const ERROR_TEXT: Record<string, string> = {
  unreachable: "The PC didn't answer, so nothing was sent.",
  'pc-control-unavailable': "Couldn't reach the Raspberry Pi.",
  'action-failed': 'The PC refused the request.',
};

const PENDING_TEXT: Record<PcAction, string> = {
  wake: 'Waking up…',
  shutdown: 'Shutting down…',
  restart: 'Restarting…',
};

async function postAction(action: PcAction): Promise<string | null> {
  try {
    const res = await fetch(`/api/pc/${action}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      // The server wants the action named again in a JSON body; see the route in server/src/index.ts.
      body: JSON.stringify({ confirm: action }),
    });
    if (res.ok) return null;
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    return ERROR_TEXT[body.error ?? ''] ?? 'Something went wrong.';
  } catch {
    return "Couldn't reach the dashboard server.";
  }
}

export function formatUptime(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ${minutes % 60}m`;
  return `${Math.floor(hours / 24)}d ${hours % 24}h`;
}

type Tone = 'on' | 'busy' | 'off';

/** The card's headline and detail line. */
export function describePc(data: PcControlData, now: number): { title: string; detail: string; tone: Tone } {
  const pending = data.pendingAction;
  if (pending) {
    const waited = now - Date.parse(pending.requestedAt);
    if (pending.action === 'shutdown' && data.state === 'online' && waited > BLOCKED_AFTER_MS) {
      return { title: 'Still on', detail: 'An app may be blocking the shutdown. Check the PC.', tone: 'busy' };
    }
    return { title: PENDING_TEXT[pending.action], detail: 'Waiting for the PC to respond', tone: 'busy' };
  }
  if (data.state === 'off') return { title: 'Off', detail: 'Ready to wake remotely', tone: 'off' };
  if (data.state === 'booting') return { title: 'Starting up', detail: 'Network is up, Windows is still loading', tone: 'busy' };
  const host = data.host;
  if (!host) return { title: 'Online', detail: 'Windows is reachable', tone: 'on' };
  let who = 'At the sign-in screen';
  if (host.consoleUser) who = host.locked ? 'Locked' : `${host.consoleUser.split('\\').at(-1)} signed in`;
  return { title: 'Online', detail: `${who} · Up ${formatUptime(host.uptimeSec)}`, tone: 'on' };
}

const STATUS_STYLE: Record<Tone, string> = {
  on: 'bg-[light-dark(#047857,#86c29e)]',
  busy: 'bg-[light-dark(#a15c07,#f5bf6c)]',
  off: 'bg-ink-faint',
};

const BUTTON = 'min-h-11 rounded-lg px-3 text-[13px] font-medium transition-colors';
const SECONDARY_BUTTON = `${BUTTON} border border-card-border hover:bg-track`;
const POWER_OPTIONS = {
  restart: { label: 'Restart', prompt: 'Restart the PC?', detail: 'This will interrupt running apps and sessions.' },
  shutdown: { label: 'Shut down', prompt: 'Shut down the PC?', detail: 'Apps with unsaved work can block shutdown.' },
} as const;
type OnlineAction = keyof typeof POWER_OPTIONS;

function OnlineControls({ onRun }: Readonly<{ onRun: (action: OnlineAction) => void }>) {
  const [confirm, setConfirm] = useState<OnlineAction | null>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (confirm) cancelButton.current?.focus();
    else trigger.current?.focus();
  }, [confirm]);

  return (
    <>
      <div className={confirm ? 'hidden' : 'grid grid-cols-2 gap-2'}>
        {(['restart', 'shutdown'] as const).map((action) => (
          <button
            key={action}
            type="button"
            className={SECONDARY_BUTTON}
            onClick={(event) => {
              trigger.current = event.currentTarget;
              setConfirm(action);
            }}
          >
            {POWER_OPTIONS[action].label}
          </button>
        ))}
      </div>
      {confirm && (
        <div className="rounded-lg border border-card-border p-3">
          <p className="text-sm font-semibold">{POWER_OPTIONS[confirm].prompt}</p>
          <p className="mt-0.5 text-xs leading-5 text-ink-muted">{POWER_OPTIONS[confirm].detail}</p>
          <div className="mt-3 grid grid-cols-2 gap-2">
            <button ref={cancelButton} type="button" className={SECONDARY_BUTTON} onClick={() => setConfirm(null)}>
              Cancel
            </button>
            <button type="button" className={`${BUTTON} bg-rose-700 text-white hover:bg-rose-800`} onClick={() => onRun(confirm)}>
              {POWER_OPTIONS[confirm].label} PC
            </button>
          </div>
        </div>
      )}
    </>
  );
}

function pcErrorFallback(entry: WidgetEnvelope<PcControlData>) {
  if (entry.error !== 'timeout' && entry.error !== 'fetch-failed') return undefined;
  return <p className="text-sm text-ink-faint">Can't reach the Raspberry Pi right now.</p>;
}

export function PcControlWidget({ embedded = false }: Readonly<{ embedded?: boolean }> = {}) {
  const { envelope, offline, refetch } = useWidget<PcControlData>('pc-control');
  const [actionInFlight, setActionInFlight] = useState<PcAction | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 15_000);
    return () => window.clearInterval(id);
  }, []);

  async function run(action: PcAction) {
    setActionInFlight(action);
    setError(null);
    setError(await postAction(action));
    await refetch();
    setActionInFlight(null);
  }

  if (isWidgetDisabled(envelope)) return null;

  const data = envelope?.data;
  let status = data ? describePc(data, now) : null;
  if (data && (offline || envelope?.status === 'stale')) {
    status = {
      title: 'Unavailable',
      detail: offline ? 'Can’t reach the dashboard server.' : 'Can’t get a current status from the Raspberry Pi.',
      tone: 'off',
    };
  } else if (status?.tone !== 'busy' && actionInFlight) {
    status = { title: PENDING_TEXT[actionInFlight], detail: 'Sending request through the Raspberry Pi', tone: 'busy' };
  }

  return (
    <section className={embedded
      ? 'grid items-center gap-x-5 gap-y-3 px-4 py-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,15.5rem)] sm:px-5'
      : 'rounded-[0.875rem] border border-card-border bg-[light-dark(#fafaf8,#151719)] p-4 sm:p-5'}>
      <header className="min-w-0">
        <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
          <h2 className="text-[15px] font-semibold">Desktop PC</h2>
          {status && (
            <p role="status" className="inline-flex items-center gap-1.5 text-xs text-ink-muted">
              <span aria-hidden="true" className={`size-1.5 rounded-full ${STATUS_STYLE[status.tone]}`} />
              {status.title}
            </p>
          )}
        </div>
        {status && <p className="mt-0.5 break-words text-xs leading-5 text-ink-muted">{status.detail}</p>}
      </header>
      <div className={embedded ? 'empty:hidden' : 'mt-4 empty:hidden'}>
        <WidgetBody envelope={envelope} offline={offline} errorFallback={pcErrorFallback}>
          {(pc) => {
            if (offline || envelope?.status === 'stale' || actionInFlight || pc.pendingAction || pc.state === 'booting') return null;
            if (pc.state === 'online') return <OnlineControls onRun={run} />;
            return (
              <button type="button" className={`${BUTTON} w-full bg-ink text-canvas hover:bg-ink/85`} onClick={() => run('wake')}>
                Wake PC
              </button>
            );
          }}
        </WidgetBody>
      </div>
      {error && <p role="alert" className={`${embedded ? 'sm:col-span-2' : 'mt-3'} text-xs text-[light-dark(#be123c,#fda4af)]`}>{error}</p>}
    </section>
  );
}
