import { useCallback, useEffect, useRef, useState } from 'react';
import {
  codexRecoveryDataSchema,
  type CodexRecoveryData, type RecoveryAction, type RecoveryPending,
} from '@personal-dashboard/shared';
import { AiGlyph } from './AiGlyph';
import { ResetCaption } from './ResetCaption';
import { normalQuotaWait } from './recoveryRows';
import { useClaudeAutoContinue } from './ProviderAutoContinue';
import { relativeTime } from '../../lib/time';

const URL = '/api/codex-recovery';
const BUTTON = 'inline-flex min-h-9 shrink-0 items-center justify-center gap-1.5 rounded-lg px-2 text-xs font-medium text-ink-muted transition hover:bg-track hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 disabled:opacity-40';
const ICON_BUTTON = BUTTON + ' w-9 px-0';

function stateLabel(state: string): string {
  const labels: Record<string, string> = {
    waiting_reset: 'Waiting for usage reset',
    waiting_poll: 'Waiting for usage check',
    waiting_for_usage: 'Waiting for available usage',
    waiting_for_loaded_thread: 'Open this conversation in Codex',
    waiting_for_app: 'Waiting for the Codex app',
    waiting_backoff: 'Waiting to retry',
    held: 'Held',
    queued: 'Continuation queued',
    turn_started: 'Continuation running',
  };
  return labels[state] ?? state.replaceAll('_', ' ');
}

export function RecoveryRow({
  row, busy, run, showRecheck,
}: Readonly<{
  row: RecoveryPending;
  busy: boolean;
  run: (action: RecoveryAction, id: string) => void;
  showRecheck: boolean;
}>) {
  const [armed, setArmed] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const name = row.name ?? `Conversation ${row.threadId.slice(0, 8)}`;
  const ordinary = normalQuotaWait(row);
  const retryAt = ['waiting_backoff', 'waiting_retry'].includes(row.state) && row.nextRetryAt !== null ? new Date(row.nextRetryAt * 1000).toISOString() : null;
  function cancel() {
    if (!armed) {
      setArmed(true);
      timer.current = window.setTimeout(() => setArmed(false), 5_000);
      return;
    }
    window.clearTimeout(timer.current);
    setArmed(false);
    run('cancel', row.interruptionId);
  }
  return (
    <li className="border-b border-card-border py-1.5 last:border-0">
      <div className="flex items-center gap-1">
        <a className="min-w-0 flex-1 flex min-h-9 flex-col justify-center rounded-md px-1 -ml-1 transition hover:bg-track focus-visible:outline-2 focus-visible:outline-offset-2"
          href={`codex://threads/${row.threadId}`} aria-label={`Open ${name} in Codex`} title={`Open ${name} in Codex`}>
          <p className="flex items-center gap-1.5 text-xs font-medium"><span className="min-w-0 break-words">{name}</span><AiGlyph name="link" className="h-3 w-3 text-ink-muted" /></p>
          {(!ordinary || row.resetAt === null || row.resetAt * 1000 <= Date.now()) && (
            <p className="mt-0.5 text-[11px] text-ink-muted">
              {row.overlays.length ? row.overlays.map(stateLabel).join(', ') : stateLabel(row.state)}
              {retryAt && <> · <ResetCaption schedule resetsAt={retryAt} /></>}
            </p>
          )}
        </a>
        {row.canRetry && showRecheck && <button type="button" className={ICON_BUTTON} disabled={busy} onClick={() => run('retry', row.interruptionId)} aria-label={`Recheck ${name}`} title="Recheck eligibility"><AiGlyph name="refresh" className="h-3.5 w-3.5"/></button>}
        {row.canCancel && (
          <button type="button" disabled={busy} className={armed ? BUTTON + ' bg-rose-700/15 text-rose-400' : ICON_BUTTON} onClick={cancel}
            aria-label={armed ? `Confirm cancel recovery for ${name}` : `Cancel recovery for ${name}`}
            title={armed ? "Confirm cancellation" : "Cancel this interruption's recovery"}>
            <AiGlyph name="cancel" className="h-3.5 w-3.5"/>{armed && 'Confirm'}
          </button>
        )}
      </div>
    </li>
  );
}

export function useCodexRecovery() {
  const [data, setData] = useState<CodexRecoveryData | null>(null);
  const [visibility, setVisibility] = useState<'unknown' | 'hidden' | 'visible'>(import.meta.env.VITE_DEMO === 'true' ? 'hidden' : 'unknown');
  const [busy, setBusy] = useState(false);
  const [fresh, setFresh] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmResume, setConfirmResume] = useState(false);
  const reading = useRef(false);
  const mutating = useRef(false);
  const revision = useRef(0);

  const refresh = useCallback(async (force = false) => {
    if (reading.current || mutating.current || document.hidden) return;
    reading.current = true;
    const version = revision.current;
    try {
      const response = await fetch(force ? `${URL}?fresh=1` : URL, { cache: 'no-store' });
      const body: unknown = response.ok ? await response.json().catch(() => null) : null;
      if (version !== revision.current) return;
      if (response.status === 403 || response.status === 404) {
        setVisibility('hidden');
        setData(null);
        setFresh(false);
        return;
      }
      if (!response.ok) {
        if (response.status === 503) setVisibility('visible');
        setFresh(false);
        setError('Cannot reach the Windows Auto Resume watcher right now.');
        return;
      }
      const parsed = codexRecoveryDataSchema.safeParse(body);
      if (!parsed.success) { setVisibility('hidden'); setData(null); setFresh(false); return; }
      setData(parsed.data);
      setVisibility('visible');
      setFresh(true);
      setError(null);
    } catch {
      if (version === revision.current) {
        setFresh(false);
        setError("Couldn't reach the dashboard.");
      }
    } finally { reading.current = false; }
  }, []);

  const hidden = visibility === 'hidden';
  useEffect(() => {
    if (hidden) return;
    const poll = () => { void refresh(); };
    poll();
    const handle = window.setInterval(poll, 30_000);
    document.addEventListener('visibilitychange', poll);
    return () => {
      window.clearInterval(handle);
      document.removeEventListener('visibilitychange', poll);
    };
  }, [refresh, hidden]);

  async function run(action: RecoveryAction, id?: string) {
    if (!fresh || mutating.current) return;
    mutating.current = true;
    revision.current++;
    setBusy(true);
    setConfirmResume(false);
    setError(null);
    try {
      const response = await fetch(`${URL}/${action}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirm: action, ...(id ? { interruptionId: id } : {}) }),
      });
      const parsed = codexRecoveryDataSchema.safeParse(await response.json().catch(() => null));
      if (response.ok && parsed.success) {
        setData(parsed.data);
        setFresh(true);
      } else {
        setFresh(false);
        setError(response.status === 409
          ? 'That recovery is no longer eligible. Refresh its status.'
          : 'The request could not be confirmed. Refresh before trying again.');
      }
    } catch {
      setFresh(false);
      setError('The request could not be confirmed. Refresh before trying again.');
    } finally { mutating.current = false; setBusy(false); }
  }

  const claude = useClaudeAutoContinue(visibility === 'visible');
  return { data, visibility, busy, fresh, error, confirmResume, setConfirmResume, refresh, run, claude };
}

export function RecoveryConfirmation({ recovery }: Readonly<{ recovery: ReturnType<typeof useCodexRecovery> }>) {
  const { busy, fresh, confirmResume, setConfirmResume, run, claude } = recovery;
  if (recovery.visibility !== 'visible') return null;
  return (
    <>
      {claude.controls}
      {confirmResume && (
        <div className="flex flex-wrap items-center justify-between gap-1 rounded-lg border border-card-border px-2">
          <p className="text-xs text-ink-muted">Resume the Codex recovery watcher?</p>
          <div className="ml-auto flex gap-1">
            <button type="button" className={BUTTON} onClick={() => setConfirmResume(false)}>Cancel</button>
            <button type="button" className={BUTTON} disabled={!fresh || busy} onClick={() => void run('resume')}>Confirm resume</button>
          </div>
        </div>
      )}
    </>
  );
}

export function RecoveryControls({
  recovery, unscheduled, olderExceptions, scheduled,
}: Readonly<{
  recovery: ReturnType<typeof useCodexRecovery>;
  unscheduled: RecoveryPending[];
  olderExceptions: RecoveryPending[];
  scheduled: React.ReactNode;
}>) {
  const { data, visibility, busy, fresh, error, refresh, run, claude } = recovery;
  if (visibility === 'hidden') return null;
  const enabled = data?.enabled === true;
  const running = data?.watcherRunning === true && data.watcherTicking;
  const status = !fresh ? 'Status unavailable' : !running ? 'Watcher unavailable' : !enabled ? null : data?.observeOnly ? 'Observe only' : !data?.earlyRecheckEnabled ? 'Early checks off' : !data?.recoverUsageLimit ? 'Usage recovery off' : null;
  const showRecheck = !data?.earlyRecheckEnabled || !data.liveAccount;
  const renderRow = (row: RecoveryPending) => <RecoveryRow key={row.interruptionId} row={row} busy={!fresh || busy} showRecheck={showRecheck || !normalQuotaWait(row)} run={(action, id) => void run(action, id)} />;
  return (
    <section aria-labelledby="ai-auto-resume">
      <header className="ai-ledger-section-heading">
        <h2 id="ai-auto-resume">Recovery queue</h2>
        <button type="button" className={ICON_BUTTON} disabled={busy || (visibility === 'unknown' && !error)} onClick={() => { void refresh(true); void claude.read(); }} aria-label="Refresh recovery status" title="Refresh recovery status"><AiGlyph name="refresh" /></button>
      </header>
      {visibility === "unknown" && !error ? (
        <p role="status" className="text-xs text-ink-muted">Checking recovery status…</p>
      ) : <div className="space-y-2">
        {claude.data?.managed && <p className="text-xs text-amber-400">Claude managed settings present.</p>}
        {claude.error && <p className="text-xs text-amber-400">{claude.error}</p>}
        {status && <p className="text-xs text-amber-400">{status}{data && !fresh && <span className="ml-2 text-ink-faint">Updated {relativeTime(data.checkedAt)}</span>}</p>}
        {data && (
          <>
            {scheduled}
            {unscheduled.length > 0 && <><h3 className="text-xs font-medium text-ink-muted">Other recovery states</h3><ul>{unscheduled.map(renderRow)}</ul></>}
            {unscheduled.length === 0 && !scheduled && <p className="text-xs text-ink-muted">No pending Codex recoveries.</p>}
            {olderExceptions.length > 0 && (
              <details className="border-t border-card-border pt-2">
                <summary className="cursor-pointer text-[11px] text-ink-muted">Earlier exceptions ({olderExceptions.length})</summary>
                <ul>{olderExceptions.map(renderRow)}</ul>
              </details>
            )}
          </>
        )}
        {error && <p role="alert" className="text-xs text-[light-dark(#be123c,#fda4af)]">{error}</p>}
      </div>}
    </section>
  );
}
