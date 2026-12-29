import { useEffect, useRef, useState, type ReactNode } from 'react';
import { remyDataSchema, type RemyData, type RemyHandoff, type RemyProof } from '@personal-dashboard/shared';

const minute = 60_000;
let lastRequestAt = -Infinity;
const dateTime = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const dateOnly = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
const proofLabels: Record<RemyProof['kind'], string> = {
  'fixture-passed': 'Native checks passed',
  'capture-produced': 'Capture created',
  'pack-built': 'Pack built',
};

function EvidenceTime({ at, fallback }: Readonly<{ at: string | null; fallback?: string }>) {
  if (!at) {
    const date = fallback ? new Date(`${fallback}T12:00:00Z`) : null;
    return date && Number.isFinite(date.getTime()) ? <time dateTime={fallback}>{dateOnly.format(date)}</time> : null;
  }
  return <time dateTime={at}>{dateTime.format(new Date(at))}</time>;
}

function HandoffRow({ event }: Readonly<{ event: RemyHandoff }>) {
  return (
    <li className="ai-remy-row">
      <div>
        <p>{event.topic}</p>
        <small>
          {event.from}{event.to.length > 0 && ` to ${event.to.join(' / ')}`}
          {event.askedForReply && ' · Reply requested'}
        </small>
      </div>
      <EvidenceTime at={event.at} fallback={event.date} />
    </li>
  );
}

function ProofRow({ proof }: Readonly<{ proof: RemyProof }>) {
  return (
    <li className="ai-remy-row">
      <div><p>{proofLabels[proof.kind]}</p><small>{proof.label}</small></div>
      <EvidenceTime at={proof.at} />
    </li>
  );
}

function EvidenceList({ title, entries, empty }: Readonly<{ title: string; entries: ReactNode[]; empty: string }>) {
  return (
    <div>
      <h3>{title}<span>{entries.length}</span></h3>
      {entries.length ? <ul>{entries.slice(0, 2)}</ul> : <p className="ai-ledger-note">{empty}</p>}
      {entries.length > 2 && (
        <details className="ai-remy-earlier">
          <summary><span className="ai-remy-more">Show {entries.length - 2} earlier</span><span className="ai-remy-less">Show less</span></summary>
          <ul>{entries.slice(2)}</ul>
        </details>
      )}
    </div>
  );
}

export function RemyDetail({ jump, open, onOpenChange }: Readonly<{ jump: boolean; open: boolean; onOpenChange: (open: boolean) => void }>) {
  const ref = useRef<HTMLDetailsElement>(null);
  const [data, setData] = useState<RemyData | null>(null);
  const [error, setError] = useState(false);
  const [forbidden, setForbidden] = useState(false);

  useEffect(() => {
    if (!jump) return;
    ref.current?.focus({ preventScroll: true });
    ref.current?.scrollIntoView({ block: 'start' });
  }, [jump]);

  useEffect(() => {
    const section = ref.current;
    if (!section || forbidden || !open) return;
    const controller = new AbortController();
    let visible = false;
    let inFlight = false;
    let timer: number | undefined;

    function schedule() {
      window.clearTimeout(timer);
      if (!visible || document.hidden || inFlight || controller.signal.aborted) return;
      setData(previous => previous?.freshness === 'fresh' && previous.snapshot &&
        Date.now() - Date.parse(previous.snapshot.observedAt) > 120_000
        ? { ...previous, freshness: 'last-known' } : previous);
      const delay = minute - (performance.now() - lastRequestAt);
      if (delay > 0) timer = window.setTimeout(schedule, delay);
      else void read();
    }

    async function read() {
      inFlight = true;
      lastRequestAt = performance.now();
      try {
        const response = await fetch('/api/remy', { cache: 'no-store', signal: controller.signal });
        if (controller.signal.aborted) return;
        if (response.status === 403 || response.status === 404) {
          controller.abort();
          setForbidden(true);
          setData(null);
          return;
        }
        if (!response.ok) throw new Error('unavailable');
        const parsed = remyDataSchema.parse(await response.json());
        if (!controller.signal.aborted) {
          setData(parsed);
          setError(false);
        }
      } catch {
        if (!controller.signal.aborted) {
          setError(true);
          setData(previous => previous?.snapshot ? { ...previous, freshness: 'last-known' } : previous);
        }
      } finally {
        inFlight = false;
        schedule();
      }
    }

    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      schedule();
    });
    observer.observe(section);
    document.addEventListener('visibilitychange', schedule);
    return () => {
      controller.abort();
      observer.disconnect();
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', schedule);
    };
  }, [forbidden, open]);

  if (forbidden) return null;
  const snapshot = data?.snapshot;
  const fresh = data?.freshness === 'fresh';
  const copies = fresh ? snapshot?.nativeCopies : null;

  return (
    <details id="ai-remy" className="ai-ledger-remy" aria-labelledby="ai-remy-title" tabIndex={-1} ref={ref} open={open} onToggle={event => onOpenChange(event.currentTarget.open)}>
      <summary className="ai-ledger-section-heading ai-remy-summary">
        <h2 id="ai-remy-title">Remy activity</h2>
        <span className="ai-remy-disclosure-label" aria-hidden="true"><span className="ai-remy-more">Show</span><span className="ai-remy-less">Hide</span></span>
      </summary>
      {snapshot ? (
        <>
          <div className="ai-remy-project">
            <div>
              <p>A Gentlemen’s Dispute</p>
              <small>{fresh ? 'Observed' : 'Last observed'} <EvidenceTime at={snapshot.observedAt} /></small>
              {snapshot.partial && <small>Partial snapshot</small>}
            </div>
            <div className="ai-remy-copies">
              <p>{copies == null ? 'Not current' : copies.length ? copies.map(copy => `#${copy}`).join(', ') : 'None detected'}</p>
              <small>Game test instances</small>
            </div>
          </div>
          <div className="ai-remy-evidence">
            <EvidenceList title="Recent handoffs" empty="No project handoffs observed."
              entries={snapshot.handoffs.map(event => <HandoffRow key={event.id} event={event} />)} />
            <EvidenceList title="Recent builds & checks" empty="No completed markers observed."
              entries={snapshot.proofs.map(proof => <ProofRow key={proof.id} proof={proof} />)} />
          </div>
        </>
      ) : <p className="ai-ledger-note" role="status">
        {error ? 'Project activity unavailable.' : data ? 'No desktop project observation yet.' : 'Reading project activity…'}
      </p>}
    </details>
  );
}
