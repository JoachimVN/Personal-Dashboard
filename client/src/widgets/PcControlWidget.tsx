import { useEffect, useRef, useState } from 'react';
import type {
  PcAction,
  PcAgent,
  PcAgentAction,
  PcAgents,
  PcAgentSession,
  PcControlData,
  WidgetEnvelope,
} from '@personal-dashboard/shared';
import { useWidget } from '../useWidget';
import { isWidgetDisabled, WidgetBody } from '../components/WidgetCard';

/** A shutdown still not done after this is most likely blocked by an app with unsaved work. */
const BLOCKED_AFTER_MS = 3 * 60_000;

/** Ended agent sessions stay listed this long, so you can see why one stopped. */
const ENDED_VISIBLE_MS = 6 * 60 * 60_000;
const CONFIRM_WINDOW_MS = 4_000;

const ERROR_TEXT: Record<string, string> = {
  unreachable: "The PC didn't answer, so nothing was sent.",
  'pc-control-unavailable': "Couldn't reach the Raspberry Pi.",
  'action-failed': 'The PC refused the request.',
  'invalid-folder': "That folder isn't in the dashboard's list.",
};

const PENDING_TEXT: Record<PcAction, string> = {
  wake: 'Waking up…',
  shutdown: 'Shutting down…',
  restart: 'Restarting…',
};

async function post(url: string, payload: object): Promise<string | null> {
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      // The server wants the action named again in a JSON body; see the routes in server/src/index.ts.
      body: JSON.stringify(payload),
    });
    if (res.ok) return null;
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    return ERROR_TEXT[body.error ?? ''] ?? 'Something went wrong.';
  } catch {
    return "Couldn't reach the dashboard server.";
  }
}

const postAction = (action: PcAction) => post(`/api/pc/${action}`, { confirm: action });
const postAgent = (action: PcAgentAction, agent: PcAgent, folder: string | null) =>
  post(`/api/pc/agent/${action}`, { confirm: action, agent, folder });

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

const COMPACT_BUTTON = 'min-h-9 rounded-lg border border-card-border px-3 text-xs font-medium transition-colors hover:bg-track';

function OnlineControls({ onRun, compact = false }: Readonly<{ onRun: (action: OnlineAction) => void; compact?: boolean }>) {
  const [confirm, setConfirm] = useState<OnlineAction | null>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (confirm) cancelButton.current?.focus();
    else trigger.current?.focus();
  }, [confirm]);

  if (compact) {
    return confirm ? (
      <div className="flex flex-wrap items-center justify-end gap-2">
        <p className="text-xs font-semibold">{POWER_OPTIONS[confirm].prompt}</p>
        <button ref={cancelButton} type="button" className={COMPACT_BUTTON} onClick={() => setConfirm(null)}>Cancel</button>
        <button type="button" className="min-h-9 rounded-lg bg-rose-700 px-3 text-xs font-semibold text-white hover:bg-rose-800" onClick={() => onRun(confirm)}>
          {POWER_OPTIONS[confirm].label} PC
        </button>
      </div>
    ) : (
      <div className="flex gap-2">
        {(['restart', 'shutdown'] as const).map((action) => (
          <button
            key={action}
            type="button"
            className={COMPACT_BUTTON}
            onClick={(event) => {
              trigger.current = event.currentTarget;
              setConfirm(action);
            }}
          >
            {POWER_OPTIONS[action].label}
          </button>
        ))}
      </div>
    );
  }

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

function ActionButton({
  label,
  confirmLabel,
  disabled,
  onRun,
  compact = false,
}: Readonly<{
  label: string;
  /** Set for actions that need a second tap. */
  confirmLabel?: string;
  disabled: boolean;
  onRun: () => void;
  /** A small button for a list row instead of a full-width one. */
  compact?: boolean;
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
    onRun();
  }

  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={`rounded-xl text-sm font-medium transition-colors disabled:opacity-40 ${
        compact ? 'min-h-9 shrink-0 px-3' : 'min-h-11 flex-1 px-3'
      } ${armed ? 'bg-red-500/80 text-white' : 'bg-track hover:bg-white/10'}`}
    >
      {armed ? confirmLabel : label}
    </button>
  );
}

export function folderLabel(folder: string | null): string {
  return folder ?? 'All repos';
}

export function sessionLabel(session: PcAgentSession): string {
  if (session.agent === 'codex') return 'Codex';
  return `Claude · ${folderLabel(session.folder)}`;
}

/** What a session row says, and its dot. */
export function describeAgentSession(session: PcAgentSession, now: number): { text: string; tone: Tone } {
  switch (session.phase) {
    case 'waking':
      return { text: 'Waking the PC…', tone: 'busy' };
    case 'starting':
      return { text: 'Connecting…', tone: 'busy' };
    case 'running': {
      const minutes = Math.max(0, Math.floor((now - Date.parse(session.since)) / 60_000));
      return { text: `Ready · ${formatUptime(minutes * 60)}`, tone: 'on' };
    }
    case 'ended':
      return { text: session.lastLine ? `Ended: ${session.lastLine}` : 'Ended', tone: 'off' };
    case 'stopped':
      return { text: 'Stopped', tone: 'off' };
  }
}

/** Sessions worth a row: anything live, plus recent ends (to see why). Stopped ones go away. */
export function visibleAgentSessions(agents: PcAgents, now: number): PcAgentSession[] {
  return agents.sessions.filter(
    (s) => s.phase !== 'stopped' && (s.phase !== 'ended' || now - Date.parse(s.since) < ENDED_VISIBLE_MS),
  );
}

const isLive = (s: PcAgentSession) => s.phase === 'waking' || s.phase === 'starting' || s.phase === 'running';

function AgentsSection({
  agents,
  now,
  busy,
  onRun,
}: Readonly<{
  agents: PcAgents;
  now: number;
  busy: boolean;
  onRun: (action: PcAgentAction, agent: PcAgent, folder: string | null) => void;
}>) {
  const options: (string | null)[] = [null, ...agents.claudeFolders];
  const [choice, setChoice] = useState<string | null>(null);
  const live = agents.sessions.filter(isLive);
  const claudeLive = live.some((s) => s.agent === 'claude' && s.folder === choice);
  const codexLive = live.some((s) => s.agent === 'codex');
  const rows = visibleAgentSessions(agents, now);

  return (
    <div className="space-y-3 border-t border-white/5 pt-4">
      <p className="text-sm font-medium">Coding agents on the PC</p>
      <div className="flex gap-2">
        {options.length > 1 && (
          <select
            aria-label="Claude folder"
            value={choice ?? ''}
            onChange={(e) => setChoice(e.target.value || null)}
            className="min-h-11 min-w-0 flex-1 rounded-xl bg-track px-3 text-sm"
          >
            {options.map((folder) => (
              <option key={folder ?? ''} value={folder ?? ''}>
                {folderLabel(folder)}
              </option>
            ))}
          </select>
        )}
        <ActionButton
          label={claudeLive ? 'Claude running' : 'Start Claude'}
          disabled={busy || claudeLive}
          onRun={() => onRun('start', 'claude', choice)}
        />
      </div>
      <div className="flex">
        <ActionButton
          label={codexLive ? 'Codex running' : 'Start Codex'}
          disabled={busy || codexLive}
          onRun={() => onRun('start', 'codex', null)}
        />
      </div>
      {rows.length > 0 && (
        <ul className="space-y-2">
          {rows.map((session) => {
            const { text, tone } = describeAgentSession(session, now);
            return (
              <li key={`${session.agent}:${session.folder ?? ''}`} className="flex items-center gap-3">
                <span aria-hidden className={`h-2 w-2 shrink-0 rounded-full ${STATUS_STYLE[tone]}`} />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm">{sessionLabel(session)}</p>
                  <p className="truncate text-xs text-ink-muted">{text}</p>
                </div>
                {session.phase === 'running' && session.url && (
                  <a
                    href={session.url}
                    target="_blank"
                    rel="noreferrer"
                    className="flex min-h-9 shrink-0 items-center rounded-xl bg-track px-3 text-sm font-medium hover:bg-white/10"
                  >
                    Open
                  </a>
                )}
                {isLive(session) && (
                  <ActionButton
                    compact
                    label="Stop"
                    confirmLabel="Tap to stop"
                    disabled={busy}
                    onRun={() => onRun('stop', session.agent, session.folder)}
                  />
                )}
              </li>
            );
          })}
        </ul>
      )}
      <p className="text-[11px] text-ink-faint">
        Wakes the PC if it's off. Claude sessions show up in the Claude app, Codex in the ChatGPT app.
      </p>
    </div>
  );
}

function pcErrorFallback(entry: WidgetEnvelope<PcControlData>) {
  if (entry.error !== 'timeout' && entry.error !== 'fetch-failed') return undefined;
  return <p className="text-sm text-ink-faint">Can't reach the Raspberry Pi right now.</p>;
}

/** `card` is the full widget with coding agents; `row` is a slim power strip (AI page). */
export function PcControlWidget({ variant = 'card' }: Readonly<{ variant?: 'card' | 'row' }> = {}) {
  const { envelope, offline, refetch, refresh, refreshing } = useWidget<PcControlData>('pc-control');
  const [actionInFlight, setActionInFlight] = useState<PcAction | 'agent' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 15_000);
    return () => window.clearInterval(id);
  }, []);

  async function send(action: PcAction | 'agent', request: () => Promise<string | null>) {
    setActionInFlight(action);
    setError(null);
    try {
      setError(await request());
      await refetch();
    } finally {
      setActionInFlight(null);
    }
  }
  const run = (action: PcAction) => send(action, () => postAction(action));
  const runAgent = (action: PcAgentAction, agent: PcAgent, folder: string | null) =>
    send('agent', () => postAgent(action, agent, folder));

  if (isWidgetDisabled(envelope)) return null;

  const data = envelope?.data;
  let status = data ? describePc(data, now) : null;
  if (offline || envelope?.status === 'stale' || envelope?.status === 'error') {
    status = {
      title: 'Unavailable',
      detail: offline ? 'Can’t reach the dashboard server.' : 'Can’t get a current status from the Raspberry Pi.',
      tone: 'off',
    };
  } else if (status?.tone !== 'busy' && actionInFlight && actionInFlight !== 'agent') {
    status = { title: PENDING_TEXT[actionInFlight], detail: 'Sending request through the Raspberry Pi', tone: 'busy' };
  }

  const row = variant === 'row';
  const controls = status?.title === 'Unavailable' ? (
    <button type="button" disabled={refreshing} className={row ? COMPACT_BUTTON : `${SECONDARY_BUTTON} w-full`} onClick={() => void refresh()}>
      {refreshing ? 'Checking…' : 'Check status'}
    </button>
  ) : (
    <WidgetBody envelope={envelope} offline={offline} errorFallback={pcErrorFallback}>
      {(pc) => {
        if (offline || envelope?.status === 'stale' || actionInFlight || pc.pendingAction || pc.state === 'booting') return null;
        if (pc.state === 'online') {
          return row ? (
            <details className="ai-pc-power">
              <summary>Power</summary>
              <div><OnlineControls onRun={run} compact /></div>
            </details>
          ) : <OnlineControls onRun={run} />;
        }
        return (
          <button
            type="button"
            className={row
              ? 'min-h-9 rounded-lg bg-ink px-3 text-xs font-semibold text-canvas hover:bg-ink/85'
              : `${BUTTON} w-full bg-ink text-canvas hover:bg-ink/85`}
            onClick={() => run('wake')}
          >
            Wake PC
          </button>
        );
      }}
    </WidgetBody>
  );

  if (row) {
    return (
      <section
        aria-label="Desktop PC power"
        className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-xl border border-card-border bg-[light-dark(#fafaf8,#151719)] px-4 py-2"
      >
          <p className="flex min-w-0 items-center gap-x-1.5 text-xs whitespace-nowrap">
            <span className="text-[13px] font-semibold">PC</span>
          {status && (
            <>
                <span role="status" title={status.detail} className="inline-flex items-center gap-1.5 text-ink-muted">
                <span aria-hidden="true" className={`size-1.5 rounded-full ${STATUS_STYLE[status.tone]}`} />
                {status.title}
                  <span className="sr-only">. {status.detail}</span>
              </span>
            </>
          )}
        </p>
        <div className="empty:hidden">{controls}</div>
        {error && <p role="alert" className="basis-full text-xs text-[light-dark(#be123c,#fda4af)]">{error}</p>}
      </section>
    );
  }

  return (
    <section className="rounded-[0.875rem] border border-card-border bg-[light-dark(#fafaf8,#151719)] p-4 sm:p-5">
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
      <div className="mt-4 empty:hidden">{controls}</div>
      {!offline && envelope?.status === 'ready' && data?.agents && (
        <AgentsSection agents={data.agents} now={now} busy={actionInFlight !== null || data.pendingAction !== null} onRun={runAgent} />
      )}
      {error && <p role="alert" className="mt-3 text-xs text-[light-dark(#be123c,#fda4af)]">{error}</p>}
    </section>
  );
}
