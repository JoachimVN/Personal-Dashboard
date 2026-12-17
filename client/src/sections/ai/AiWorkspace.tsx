import { useCallback, useEffect, useState } from 'react';
import { deskSessionsSchema, type DeskAction, type DeskSessions, type DeskTool } from '@personal-dashboard/shared';
import { PcControlWidget } from '../../widgets/PcControlWidget';
import './workspace.css';

const SESSION_TEXT: Record<DeskSessions[DeskTool], string> = {
  idle: 'No session',
  starting: 'Connecting to the PC…',
  open: 'Session open',
  stopping: 'Stopping…',
  ended: 'Session ended',
};

type DeskRequest = { tool: DeskTool; action: DeskAction };

/** Desk session state for both tools, polled while the page is visible and paused during a request. */
export function useDeskSessions() {
  const [sessions, setSessions] = useState<DeskSessions | null | undefined>(undefined);
  const [request, setRequest] = useState<DeskRequest | null>(null);
  const [error, setError] = useState<{ tool: DeskTool; text: string } | null>(null);

  useEffect(() => {
    if (request) return;
    const controller = new AbortController();
    let inFlight = false;

    async function checkSessions() {
      if (inFlight || document.visibilityState === 'hidden') return;
      inFlight = true;
      try {
        const response = await fetch('/api/desk', { signal: controller.signal });
        const state = response.ok ? deskSessionsSchema.parse(await response.json()) : null;
        if (!controller.signal.aborted) setSessions(state);
      } catch {
        if (!controller.signal.aborted) setSessions(null);
      } finally {
        inFlight = false;
      }
    }

    void checkSessions();
    const interval = window.setInterval(checkSessions, 8_000);
    document.addEventListener('visibilitychange', checkSessions);
    return () => {
      controller.abort();
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', checkSessions);
    };
  }, [request]);

  const run = useCallback(async (tool: DeskTool, action: DeskAction, label: string) => {
    setRequest({ tool, action });
    setError(null);
    try {
      const response = await fetch(`/api/desk/${tool}/${action}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tool, confirm: action }),
      });
      if (!response.ok) throw new Error('Session request failed');
      const body: unknown = await response.json();
      setSessions(body === null ? null : deskSessionsSchema.parse(body));
    } catch {
      setError({ tool, text: `Couldn’t ${action} ${label}.` });
    } finally {
      setRequest(null);
    }
  }, []);

  return { sessions, request, error, run };
}

export type DeskSessionsState = ReturnType<typeof useDeskSessions>;

/** One tool's desk session: its state, the Pi command, and start/stop. Sits inside the tool's usage card. */
export function DeskSessionStrip({ tool, label, desk }: Readonly<{ tool: DeskTool; label: string; desk: DeskSessionsState }>) {
  const { sessions, request, error, run } = desk;
  const [confirmStop, setConfirmStop] = useState(false);
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState(false);
  const state = request?.tool === tool ? (request.action === 'start' ? 'starting' : 'stopping') : sessions?.[tool];
  const canStop = state === 'open' || state === 'starting';

  async function copy() {
    try {
      await navigator.clipboard.writeText(`desk ${tool}`);
      setCopied(true);
      setCopyError(false);
    } catch {
      setCopyError(true);
    }
  }

  const note = error?.tool === tool ? error.text
    : copyError ? `Run desk ${tool} in the Pi terminal.`
      : sessions === null ? 'Direct controls are unavailable. Run the command in the Pi terminal.' : null;

  return (
    <div className="ai-session">
      <div className="ai-session-row">
        <p role="status" className="ai-session-state" data-state={state}>
          <span aria-hidden="true" />
          {state ? SESSION_TEXT[state] : sessions === undefined ? 'Checking session…' : 'Status unavailable'}
        </p>
        <div className="ai-session-actions">
          {confirmStop && canStop ? (
            <>
              <button type="button" autoFocus className="ai-session-button" onClick={() => setConfirmStop(false)}>Cancel</button>
              <button
                type="button"
                className="ai-session-button ai-session-button--danger"
                onClick={() => { setConfirmStop(false); void run(tool, 'stop', label); }}
              >
                Stop {label}
              </button>
            </>
          ) : (
            <>
              <button type="button" className="ai-session-button ai-session-command" aria-label={`Copy desk ${tool} command`} onClick={() => void copy()}>
                <code>desk {tool}</code>
                <span role="status">{copied ? 'Copied' : 'Copy'}</span>
              </button>
              {canStop ? (
                <button
                  type="button"
                  className="ai-session-button"
                  aria-label={`Review stop for ${label}`}
                  disabled={request !== null}
                  onClick={() => setConfirmStop(true)}
                >
                  Stop
                </button>
              ) : (
                <button
                  type="button"
                  className="ai-session-button ai-session-button--primary"
                  aria-label={`Start ${label}`}
                  disabled={(state !== 'idle' && state !== 'ended') || request !== null}
                  onClick={() => void run(tool, 'start', label)}
                >
                  Start
                </button>
              )}
            </>
          )}
        </div>
      </div>
      {note && <p className="ai-session-note" role={error?.tool === tool ? 'alert' : undefined}>{note}</p>}
    </div>
  );
}

/** Page heading plus a slim PC power row. Tool sessions live in each tool's usage card. */
export function AiWorkspace() {
  return (
    <section aria-labelledby="ai-workspace-title" className="ai-workspace">
      <header className="ai-workspace-heading">
        <h1 id="ai-workspace-title">AI workspace</h1>
        <a className="ai-desk-link" href="https://connect.raspberrypi.com/devices" target="_blank" rel="noreferrer">
          Open Pi terminal <span aria-hidden>↗</span>
        </a>
      </header>
      <PcControlWidget variant="row" />
    </section>
  );
}
