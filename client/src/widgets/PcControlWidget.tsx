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
import { WidgetCard } from '../components/WidgetCard';

/** How long a destructive button waits for its second tap. */
const CONFIRM_WINDOW_MS = 4_000;
/** A shutdown still not done after this is most likely blocked by an app with unsaved work. */
const BLOCKED_AFTER_MS = 3 * 60_000;

/** Ended agent sessions stay listed this long, so you can see why one stopped. */
const ENDED_VISIBLE_MS = 6 * 60 * 60_000;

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
                <span aria-hidden className={`h-2 w-2 shrink-0 rounded-full ${TONE_DOT[tone]}`} />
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

export function PcControlWidget() {
  const { envelope, offline, refetch } = useWidget<PcControlData>('pc-control');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 15_000);
    return () => window.clearInterval(id);
  }, []);

  async function send(request: () => Promise<string | null>) {
    setBusy(true);
    setError(null);
    setError(await request());
    setBusy(false);
    refetch();
  }
  const run = (action: PcAction) => send(() => postAction(action));
  const runAgent = (action: PcAgentAction, agent: PcAgent, folder: string | null) =>
    send(() => postAgent(action, agent, folder));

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
                  <ActionButton label="Restart" confirmLabel="Tap to restart" disabled={locked} onRun={() => run('restart')} />
                  <ActionButton label="Shut down" confirmLabel="Tap to shut down" disabled={locked} onRun={() => run('shutdown')} />
                </>
              ) : (
                <ActionButton label="Wake" disabled={locked || data.state === 'booting'} onRun={() => run('wake')} />
              )}
            </div>
            {error && (
              <p role="alert" className="text-xs text-red-400">
                {error}
              </p>
            )}
            <p className="text-[11px] text-ink-faint">Shutdown is graceful: apps with unsaved work can stop it.</p>
            {data.agents && <AgentsSection agents={data.agents} now={now} busy={busy} onRun={runAgent} />}
          </div>
        );
      }}
    </WidgetCard>
  );
}
