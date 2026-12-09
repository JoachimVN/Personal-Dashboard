import { useEffect, useRef, useState } from 'react';
import type { PcAction, PcControlData, WidgetEnvelope } from '@personal-dashboard/shared';
import { useWidget } from '../useWidget';
import { WidgetCard } from '../components/WidgetCard';

/** How long a destructive button waits for its second tap. */
const CONFIRM_WINDOW_MS = 4_000;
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
    return { title: PENDING_TEXT[pending.action], detail: 'Following it from the Raspberry Pi', tone: 'busy' };
  }
  if (data.state === 'off') return { title: 'Off', detail: 'Wake it from here', tone: 'off' };
  if (data.state === 'booting') return { title: 'Starting up', detail: 'Network is up, Windows is still loading', tone: 'busy' };
  const host = data.host;
  if (!host) return { title: 'On', detail: 'Reachable, but no details came back', tone: 'on' };
  let who = 'At the sign-in screen';
  if (host.consoleUser) who = host.locked ? 'Locked' : `${host.consoleUser.split('\\').at(-1)} signed in`;
  return { title: 'On', detail: `Up ${formatUptime(host.uptimeSec)} · ${who}`, tone: 'on' };
}

const TONE_DOT: Record<Tone, string> = {
  on: 'bg-emerald-400',
  busy: 'bg-amber-400 animate-pulse',
  off: 'bg-ink-faint',
};

function ActionButton({
  action,
  label,
  confirmLabel,
  disabled,
  onRun,
}: Readonly<{
  action: PcAction;
  label: string;
  /** Set for actions that need a second tap. */
  confirmLabel?: string;
  disabled: boolean;
  onRun: (action: PcAction) => void;
}>) {
  const [armed, setArmed] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  function onClick() {
    if (confirmLabel && !armed) {
      setArmed(true);
      timer.current = window.setTimeout(() => setArmed(false), CONFIRM_WINDOW_MS);
      return;
    }
    window.clearTimeout(timer.current);
    setArmed(false);
    onRun(action);
  }

  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={`min-h-11 flex-1 rounded-xl px-3 text-sm font-medium transition-colors disabled:opacity-40 ${
        armed ? 'bg-red-500/80 text-white' : 'bg-track hover:bg-white/10'
      }`}
    >
      {armed ? confirmLabel : label}
    </button>
  );
}

function pcErrorFallback(entry: WidgetEnvelope<PcControlData>) {
  if (entry.error !== 'timeout' && entry.error !== 'fetch-failed') return undefined;
  return <p className="text-sm text-ink-faint">Can't reach the Raspberry Pi right now.</p>;
}

export function PcControlWidget() {
  const { envelope, offline, refetch } = useWidget<PcControlData>('pc-control');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 15_000);
    return () => window.clearInterval(id);
  }, []);

  async function run(action: PcAction) {
    setBusy(true);
    setError(null);
    setError(await postAction(action));
    setBusy(false);
    refetch();
  }

  return (
    <WidgetCard title="Desktop PC" envelope={envelope} offline={offline} errorFallback={pcErrorFallback}>
      {(data) => {
        const { title, detail, tone } = describePc(data, now);
        const locked = busy || data.pendingAction !== null;
        return (
          <div className="space-y-4">
            <div className="flex items-center gap-3">
              <span aria-hidden className={`h-2.5 w-2.5 shrink-0 rounded-full ${TONE_DOT[tone]}`} />
              <div className="min-w-0">
                <p className="text-lg font-semibold tracking-tight">{title}</p>
                <p className="truncate text-xs text-ink-muted">{detail}</p>
              </div>
            </div>
            <div className="flex gap-2">
              {data.state === 'online' ? (
                <>
                  <ActionButton action="restart" label="Restart" confirmLabel="Tap to restart" disabled={locked} onRun={run} />
                  <ActionButton action="shutdown" label="Shut down" confirmLabel="Tap to shut down" disabled={locked} onRun={run} />
                </>
              ) : (
                <ActionButton action="wake" label="Wake" disabled={locked || data.state === 'booting'} onRun={run} />
              )}
            </div>
            {error && (
              <p role="alert" className="text-xs text-red-400">
                {error}
              </p>
            )}
            <p className="text-[11px] text-ink-faint">Shutdown is graceful: apps with unsaved work can stop it.</p>
          </div>
        );
      }}
    </WidgetCard>
  );
}
