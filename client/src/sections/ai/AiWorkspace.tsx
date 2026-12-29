import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { deskSessionsSchema, type DeskAction, type DeskSessions, type DeskTool } from '@personal-dashboard/shared';
import { PcControlWidget } from '../../widgets/PcControlWidget';
import { AiGlyph } from './AiGlyph';
import './workspace.css';

const SESSION_TEXT: Record<DeskSessions[DeskTool], string> = {
  idle: 'No remote session',
  starting: 'Connecting to the PC…',
  open: 'Remote session open',
  stopping: 'Stopping…',
  ended: 'Remote session closed',
};

type DeskRequest = { tool: DeskTool; action: DeskAction };

/** Desk session state for both tools, polled while the page is visible and paused during a request. */
export function useDeskSessions() {
  const [sessions, setSessions] = useState<DeskSessions | null | undefined>(undefined);
  const [request, setRequest] = useState<DeskRequest | null>(null);
  const [error, setError] = useState<{ tool: DeskTool; text: string } | null>(null);

  const [statusCheck, setStatusCheck] = useState(0);

  useEffect(() => {
    if (request) return;
    const controller = new AbortController();
    let inFlight = false;

    async function checkSessions() {
      if (inFlight || controller.signal.aborted || document.hidden) return;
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

    queueMicrotask(checkSessions);
    const interval = window.setInterval(checkSessions, 8_000);
    document.addEventListener('visibilitychange', checkSessions);
    return () => {
      controller.abort();
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', checkSessions);
    };
  }, [request, statusCheck]);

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

  const recheck = () => { setSessions(undefined); setStatusCheck((check) => check + 1); };
  return { sessions, request, error, run, recheck };
}

export type DeskSessionsState = ReturnType<typeof useDeskSessions>;

/** One tool's desk session and start/stop controls. */
export function DeskSessionStrip({ tool, label, desk, autoResume }: Readonly<{ tool: DeskTool; label: string; desk: DeskSessionsState; autoResume?: ReactNode }>) {
  const { sessions, request, error, run, recheck } = desk;
  const [confirmStop, setConfirmStop] = useState(false);
  const state = request?.tool === tool ? (request.action === 'start' ? 'starting' : 'stopping') : sessions?.[tool];
  const canStop = state === 'open' || state === 'starting';

  const note = error?.tool === tool ? error.text
    : sessions === null ? 'Direct controls unavailable.' : null;

  return (
    <div className="ai-session">
        <p role="status" className={`ai-session-state${state === 'idle' || state === 'ended' ? ' sr-only' : ''}`} data-state={state}>
          <span aria-hidden="true" />
          {state ? SESSION_TEXT[state] : sessions === undefined ? 'Checking session…' : 'Status unavailable'}
        </p>
      <div className="ai-session-row">
        <div className="ai-session-actions">
          {confirmStop && canStop ? (
            <>
              <button type="button" autoFocus className="ai-session-button" onClick={() => setConfirmStop(false)}>Cancel</button>
              <button
                type="button"
                className="ai-session-button ai-session-button--danger"
                aria-label={`Confirm stop ${label}`}
                disabled={request !== null}
                onClick={() => { setConfirmStop(false); void run(tool, 'stop', label); }}
              >
                Stop
              </button>
            </>
          ) : (
            <>
              {sessions === null ? (
                <button type="button" className="ai-session-button" aria-label={`Check ${label} session status`} disabled={request !== null} onClick={recheck}>Check status</button>
              ) : canStop ? (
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
                  title={`Start a dashboard-managed remote session for ${label}`}
                  disabled={(state !== 'idle' && state !== 'ended') || request !== null}
                  onClick={() => void run(tool, 'start', label)}
                >
                  Start
                </button>
              )}
            </>
          )}
        </div>
        {autoResume && <div className="ai-ledger-resume-line"><span>Auto resume</span>{autoResume}</div>}
      </div>
      {note && <p className="ai-session-note" role={error?.tool === tool ? 'alert' : undefined}>{note}</p>}
    </div>
  );
}

/** PC power actions and access to the separate Pi terminal. */
export function AiWorkspace() {
  return (
    <div className="ai-workspace">
      <PcControlWidget variant="row" />
      <a className="ai-desk-link" href="https://connect.raspberrypi.com/devices" target="_blank" rel="noreferrer">
        Pi terminal <AiGlyph name="link" className="size-3.5" />
      </a>
    </div>
  );
}
