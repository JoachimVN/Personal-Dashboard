import { useEffect, useState } from 'react';
import { deskSessionsSchema, type DeskAction, type DeskSessions, type DeskTool } from '@personal-dashboard/shared';
import { PcControlWidget } from '../../widgets/PcControlWidget';
import { ClaudeIcon, OpenAiIcon } from './ToolIcons';
import './workspace.css';

const TOOLS = [
  { id: 'codex', label: 'Codex', icon: OpenAiIcon },
  { id: 'claude', label: 'Claude Code', icon: ClaudeIcon },
] as const;

const SESSION_TEXT: Record<DeskSessions[DeskTool], string> = {
  idle: 'Idle',
  starting: 'Connecting to the PC…',
  open: 'Session open',
  stopping: 'Stopping…',
  ended: 'Session ended',
};

export function AiWorkspace() {
  const [sessions, setSessions] = useState<DeskSessions | null | undefined>(undefined);
  const [request, setRequest] = useState<{ tool: DeskTool; action: DeskAction } | null>(null);
  const [confirmStop, setConfirmStop] = useState<DeskTool | null>(null);
  const [copied, setCopied] = useState<DeskTool | null>(null);
  const [error, setError] = useState<string | null>(null);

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

  async function run(tool: DeskTool, action: DeskAction, label: string) {
    setConfirmStop(null);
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
      setError(`Couldn’t ${action} ${label}.`);
    } finally {
      setRequest(null);
    }
  }

  async function copy(tool: DeskTool) {
    setError(null);
    try {
      await navigator.clipboard.writeText(`desk ${tool}`);
      setCopied(tool);
    } catch {
      setError(`Run desk ${tool} in the Pi terminal.`);
    }
  }

  return (
    <section aria-labelledby="ai-workspace-title" className="ai-workspace">
      <header className="ai-workspace-heading">
        <h1 id="ai-workspace-title">AI workspace</h1>
        <a className="ai-desk-link" href="https://connect.raspberrypi.com/devices" target="_blank" rel="noreferrer">
          Open Pi terminal <span aria-hidden>↗</span>
        </a>
      </header>
      <div className="ai-desk-board">
        <PcControlWidget embedded />
        <div className="ai-desk-rows">
          {TOOLS.map(({ id, label, icon: Icon }) => {
            const state = request?.tool === id ? (request.action === 'start' ? 'starting' : 'stopping') : sessions?.[id];
            const canStop = state === 'open' || state === 'starting';
            return (
              <div className="ai-desk-row" key={id}>
                <div className="ai-desk-tool">
                  <Icon className={`size-5 shrink-0 ${id === 'claude' ? 'text-claude' : 'text-openai-mark'}`} />
                  <div className="min-w-0">
                    <h2>{label}</h2>
                    <p role="status" className="ai-desk-state" data-state={state}>
                      {state ? SESSION_TEXT[state] : sessions === undefined ? 'Checking session…' : 'Status unavailable'}
                    </p>
                  </div>
                </div>
                <div className="ai-desk-actions">
                  {confirmStop === id && canStop ? (
                    <>
                      <button type="button" autoFocus className="ai-desk-command" onClick={() => setConfirmStop(null)}>Cancel</button>
                      <button type="button" className="ai-desk-stop-confirm" onClick={() => void run(id, 'stop', label)}>Stop {label}</button>
                    </>
                  ) : (
                    <>
                      <button type="button" className="ai-desk-command" aria-label={`Copy desk ${id} command`} onClick={() => void copy(id)}>
                        <code>desk {id}</code>
                        <span role="status">{copied === id ? 'Copied' : 'Copy'}</span>
                      </button>
                      {canStop ? (
                        <button type="button" className="ai-desk-stop" aria-label={`Review stop for ${label}`} disabled={request !== null} onClick={() => setConfirmStop(id)}>
                          Stop
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="ai-desk-start"
                          aria-label={`Start ${label}`}
                          disabled={(state !== 'idle' && state !== 'ended') || request !== null}
                          onClick={() => void run(id, 'start', label)}
                        >
                          Start
                        </button>
                      )}
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </div>
        {(error || sessions === null) && (
          <p className="ai-desk-note" role={error ? 'alert' : undefined}>
            {error ?? 'Direct controls are unavailable. You can still run either command in the Pi terminal.'}
          </p>
        )}
      </div>
    </section>
  );
}
