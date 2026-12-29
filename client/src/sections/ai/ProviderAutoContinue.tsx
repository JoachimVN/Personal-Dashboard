import { useCallback, useEffect, useRef, useState } from 'react';

const button = 'inline-flex min-h-9 items-center justify-center rounded-lg px-2 text-xs font-medium text-ink-muted hover:bg-track hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 disabled:opacity-40';
export function ProviderSwitch({ label, checked, disabled, onChange, title }: Readonly<{
  label: string; checked: boolean | null; disabled: boolean; onChange: () => void; title?: string;
}>) {
  return (
    <button type="button" role="switch" aria-label={label + ' auto-resume'} aria-checked={checked === true}
      disabled={disabled || checked === null} onClick={onChange} title={title}
      className="ai-ledger-switch">
      <span aria-hidden className="ai-ledger-switch-track" />
      {checked === null && <span aria-hidden>Unavailable</span>}
    </button>
  );
}

type Status = { ok: true; enabled: boolean; explicit: boolean; managed: boolean; scope: 'windows-user-default' };
function parseStatus(value: unknown): Status | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Partial<Status>;
  return v.ok === true && typeof v.enabled === 'boolean' && typeof v.explicit === 'boolean' && typeof v.managed === 'boolean' &&
    v.scope === 'windows-user-default' ? v as Status : null;
}

const URL = '/api/claude-auto-continue';
export function useClaudeAutoContinue(available: boolean) {
  const [data, setData] = useState<Status | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<'enable' | 'disable' | null>(null);
  const running = useRef(false);
  const read = useCallback(async () => {
    if (!available || running.current || document.hidden) return;
    running.current = true;
    try {
      const response = await fetch(URL, {cache:'no-store'});
      const result = response.ok ? parseStatus(await response.json()) : null;
      setData(result);
      setError(result ? null : 'Claude setting unavailable');
    } catch { setData(null); setError('Claude setting unavailable'); }
    finally { running.current = false; }
  }, [available]);
  useEffect(() => {
    if (!available) return;
    void read();
    const timer = window.setInterval(read, 30_000);
    document.addEventListener('visibilitychange', read);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', read);
    };
  }, [available, read]);
  async function apply() {
    if (!data || !confirm || data.managed || busy || running.current) return;
    setBusy(true);
    running.current = true;
    setError(null);
    try {
      const response = await fetch(URL + '/' + confirm, {
        method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({confirm,scope:'windows-user-default'}),
      });
      const result = response.ok ? parseStatus(await response.json()) : null;
      if (!result) {
        setData(null);
        setError(response.status === 409 ? 'Claude setting changed or is managed. Refresh and try again.' : 'Claude setting change could not be confirmed.');
      } else setData(result);
    } catch { setData(null); setError('Claude setting change could not be confirmed.'); }
    finally { running.current = false; setBusy(false); setConfirm(null); }
  }
  const change = () => { if (data && !data.managed && !busy) setConfirm(data.enabled ? 'disable' : 'enable'); };
  const controls = confirm ? (
    <div className="rounded-lg border border-card-border p-2 text-xs text-ink-muted">
      <p>{confirm === 'enable'
        ? 'Allow Claude on your Windows PC to continue eligible tasks unattended after usage resets?'
        : 'Turn off the Windows PC default? Automatically started waits may stop; manually started waits are unaffected.'}</p>
      <div className="mt-1 flex justify-end gap-1">
        <button type="button" className={button} onClick={() => setConfirm(null)}>Cancel</button>
        <button type="button" className={button + ' text-ink'} disabled={busy || !data || data.managed} onClick={() => void apply()}>{confirm === 'enable' ? 'Enable' : 'Disable'}</button>
      </div>
    </div>
  ) : null;
  return { data, error, busy, change, controls, read };
}
