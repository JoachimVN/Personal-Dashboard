import { useEffect, useState } from 'react';
import { remyDataSchema, type RemyData, type RemyHandoff, type RemyProof } from '@personal-dashboard/shared';
import { WidgetShell } from '../../components/WidgetCard';
import { useRemyAccess } from './remyAccess';

function eventTime(at: string) {
  const date = new Date(at);
  const now = new Date();
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const time = date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  if (date.toDateString() === now.toDateString()) return time;
  if (date.toDateString() === yesterday.toDateString()) return `Yesterday ${time}`;
  return date.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

function handoffTime(event: RemyHandoff) {
  return event.at ? eventTime(event.at) : event.date;
}

const proofLabels: Record<RemyProof['kind'], string> = {
  'fixture-passed': 'Native checks passed',
  'capture-produced': 'Capture created',
  'pack-built': 'Pack built',
};

function WorkGlyph({ kind }: { kind: RemyProof['kind'] }) {
  return (
    <span className="grid h-8 w-8 shrink-0 place-items-center rounded-xl border border-card-border text-(--accent)" aria-hidden>
      <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        {kind === 'fixture-passed' ? <path d="M5 12l4.5 4.5L19 7" /> : kind === 'capture-produced' ? (
          <><rect x="3.5" y="5" width="17" height="14" rx="2" /><path d="m10 9 5 3-5 3z" /></>
        ) : <><path d="M4 8l8-4 8 4v8l-8 4-8-4zM4 8l8 4 8-4M12 12v8" /></>}
      </svg>
    </span>
  );
}

function HandoffRow({ event }: { event: RemyHandoff }) {
  return (
    <li className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-3 border-b border-card-border py-3 last:border-b-0">
      <div className="min-w-0">
        <div className="mb-1 flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-xs font-medium text-(--accent)">
          <span>{event.from}{event.to.length ? ` → ${event.to.join(' / ')}` : ''}</span>
          {event.askedForReply && <span className="font-normal text-ink-muted">Asked for reply</span>}
        </div>
        <p className="break-words text-sm text-ink">{event.topic}</p>
      </div>
      <time className="max-w-24 text-right text-[11px] tabular-nums text-ink-faint" dateTime={event.at ?? event.date}>
        {handoffTime(event)}
      </time>
    </li>
  );
}

function ProofRow({ proof }: { proof: RemyProof }) {
  return (
    <li className="flex items-start gap-3 border-b border-card-border py-3 last:border-b-0">
      <WorkGlyph kind={proof.kind} />
      <div className="min-w-0 flex-1">
        <p className="break-words text-sm font-medium text-ink capitalize">{proof.label}</p>
        <p className="mt-0.5 text-xs text-ink-muted">{proofLabels[proof.kind]}</p>
      </div>
      <time className="max-w-24 shrink-0 text-right text-[11px] tabular-nums text-ink-faint" dateTime={proof.at}>
        {eventTime(proof.at)}
      </time>
    </li>
  );
}

function ProgressContent({ data }: { data: RemyData }) {
  const [moreHandoffs, setMoreHandoffs] = useState(false);
  const [moreProofs, setMoreProofs] = useState(false);
  const snapshot = data.snapshot;
  if (!snapshot) return <p className="glass rounded-2xl p-5 text-sm text-ink-muted">No desktop project observation yet.</p>;
  const latest = snapshot.handoffs[0];
  const earlier = snapshot.handoffs.slice(1);
  // Never present the last observation's process list as a current state.
  const copies = data.freshness === 'fresh' ? snapshot.nativeCopies : null;

  return (
    <div className="space-y-4">
      <section className="glass rounded-[1.5rem] p-5 sm:p-6" aria-label="AGD project progress">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-sm font-semibold text-ink">A Gentlemen’s Dispute</h2>
          <time dateTime={snapshot.observedAt} className="text-xs text-ink-faint">
            {data.freshness === 'fresh' ? 'Observed' : 'Last observed'} {eventTime(snapshot.observedAt)}
          </time>
        </div>
        {latest ? <div className="mt-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs">
            <span className="font-medium text-(--accent)">{latest.from}{latest.to.length ? ` → ${latest.to.join(' / ')}` : ''}</span>
            <time className="text-ink-faint tabular-nums" dateTime={latest.at ?? latest.date}>{handoffTime(latest)}</time>
          </div>
          <p className="mt-1 break-words text-xl font-semibold tracking-tight text-ink sm:text-2xl">{latest.topic}</p>
        </div> : <p className="mt-4 text-sm text-ink-muted">No recent project handoff observed.</p>}
        <div className="mt-4 flex items-baseline justify-between gap-3 border-t border-card-border pt-3 text-sm">
          <span className="text-ink-muted">Isolated test games</span>
          <span className="text-right font-medium text-ink tabular-nums">{copies === null ? 'Unknown' : copies.length ? `${copies.length} observed running` : 'None observed'}</span>
        </div>
        {snapshot.partial && <p className="mt-2 text-xs text-ink-muted">Partial desktop snapshot.</p>}
      </section>
      <div className="grid gap-4 lg:grid-cols-2">
        <WidgetShell title="Earlier handoffs">
          {earlier.length ? <ul>{earlier.slice(0, moreHandoffs ? undefined : 6).map((event) => <HandoffRow key={event.id} event={event} />)}</ul> :
            <p className="text-sm text-ink-muted">No earlier handoffs found.</p>}
          {earlier.length > 6 && <button type="button" onClick={() => setMoreHandoffs(!moreHandoffs)} aria-expanded={moreHandoffs}
            className="mt-2 py-2 text-xs font-medium text-(--accent)">{moreHandoffs ? 'Show less' : `Show all ${earlier.length}`}</button>}
        </WidgetShell>
        <WidgetShell title="Build & test evidence">
          {snapshot.proofs.length ? <ul>{snapshot.proofs.slice(0, moreProofs ? undefined : 6).map((proof) => <ProofRow key={proof.id} proof={proof} />)}</ul> :
            <p className="text-sm text-ink-muted">No recent completed markers.</p>}
          {snapshot.proofs.length > 6 && <button type="button" onClick={() => setMoreProofs(!moreProofs)} aria-expanded={moreProofs}
            className="mt-2 py-2 text-xs font-medium text-(--accent)">{moreProofs ? 'Show less' : `Show all ${snapshot.proofs.length}`}</button>}
          <p className="mt-3 text-xs text-ink-faint">Markers are not final visual review or release approval.</p>
        </WidgetShell>
      </div>
      <p className="px-1 text-xs leading-relaxed text-ink-faint">Observed PC project work only. This is not Remy’s live status; other Activity remains in ChatGPT.</p>
    </div>
  );
}

export function RemyDetail() {
  const access = useRemyAccess();
  const [data, setData] = useState<RemyData | null>(null);
  const [error, setError] = useState(false);
  const [forbidden, setForbidden] = useState(false);
  useEffect(() => {
    if (!access) return;
    const controller = new AbortController();
    let inFlight = false;
    async function read() {
      if (inFlight || document.visibilityState !== 'visible' || controller.signal.aborted) return;
      inFlight = true;
      // Returning to a long-suspended page must not briefly label old process
      // evidence as current while the next private observation is loading.
      setData((previous) => previous?.snapshot && Date.now() - Date.parse(previous.snapshot.observedAt) > 120_000
        ? { ...previous, freshness: 'last-known' } : previous);
      try {
        const response = await fetch('/api/remy', { cache: 'no-store', signal: controller.signal });
        if (controller.signal.aborted) return;
        if (response.status === 403 || response.status === 404) {
          setForbidden(true);
          setData(null);
          return;
        }
        if (!response.ok) throw new Error('unavailable');
        const parsed = remyDataSchema.parse(await response.json());
        if (controller.signal.aborted) return;
        setData(parsed);
        setForbidden(false);
        setError(false);
      } catch {
        if (!controller.signal.aborted) {
          setError(true);
          setData((previous) => previous ? { ...previous, freshness: previous.snapshot ? 'last-known' : 'unavailable' } : previous);
        }
      } finally { inFlight = false; }
    }
    void read();
    const interval = window.setInterval(() => { void read(); }, 60_000);
    const onVisible = () => { void read(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      controller.abort();
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [access]);

  if (access === null) return <p className="glass rounded-2xl p-5 text-sm text-ink-muted" role="status">Reading recent project evidence…</p>;
  if (!access || forbidden) return <p className="glass rounded-2xl p-5 text-sm text-ink-muted">Available on your private dashboard.</p>;
  if (!data) return <p className="glass rounded-2xl p-5 text-sm text-ink-muted" role="status">
    {error ? 'Could not reach the dashboard.' : 'Reading recent project evidence…'}
  </p>;
  return <ProgressContent data={data} />;
}
