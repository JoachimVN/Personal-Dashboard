import { useMemo, useRef, useState, type PointerEvent } from 'react';
import type { UsageHistoryPoint } from '@personal-dashboard/shared';
import { historyGesture, historyRuns, nearestHistoryIndex, type HistoryMetric, type HistorySample } from './usageHistory';

const W = 1000;
const H = 140;
const day = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
const dateTime = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

export type HistorySeries = {
  id: string;
  label: string;
  color: string;
  points: UsageHistoryPoint[];
};

function Traces({ runs, color, x, dashed }: Readonly<{
  runs: HistorySample[][]; color: string; x: (at: number) => number; dashed?: boolean;
}>) {
  const path = runs.filter(run => run.length > 1).map(run =>
    run.map((point, index) => `${index ? 'L' : 'M'}${x(point.at)},${H * (1 - point.percent / 100)}`).join(' '),
  ).join(' ');
  const dots = runs.filter(run => run.length === 1).map(([point]) =>
    `M${x(point.at)},${H * (1 - point.percent / 100)} h0.01`,
  ).join(' ');
  return (
    <g fill="none" stroke={color} strokeLinecap="round" strokeLinejoin="round">
      <path d={path} strokeWidth="1.5" strokeDasharray={dashed ? '4 3' : undefined} vectorEffect="non-scaling-stroke" />
      <path d={dots} strokeWidth="3" vectorEffect="non-scaling-stroke" />
    </g>
  );
}

type ScrubGesture = { pointerId: number; x: number; y: number; mode: 'pending' | 'horizontal' | 'vertical' };

function HistoryPanel({ line, metric, start, now }: Readonly<{
  line: HistorySeries; metric: HistoryMetric; start: number; now: number;
}>) {
  const [cursor, setCursor] = useState<number | null>(null);
  const gesture = useRef<ScrubGesture | null>(null);
  const duration = now - start;
  const x = (at: number) => (at - start) / duration * W;
  const runs = useMemo(() => historyRuns(line.points, metric, start, now), [line.points, metric, start, now]);
  const samples = useMemo(() => runs.flat(), [runs]);
  const index = cursor === null ? samples.length - 1 : nearestHistoryIndex(samples, cursor);
  const selected = index < 0 ? null : samples[index];
  const label = selected === null ? 'No recorded usage samples' : `${dateTime.format(selected.at)} · ${Math.round(selected.percent)}% used`;

  function selectAt(event: PointerEvent<HTMLDivElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    const target = start + Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)) * duration;
    const nearest = nearestHistoryIndex(samples, target);
    if (nearest >= 0) setCursor(samples[nearest].at);
  }
  function release(event: PointerEvent<HTMLDivElement>) {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    gesture.current = null;
  }

  return (
    <section className="ai-ledger-history-panel" data-provider={line.id} aria-label={`${line.label} usage history`}>
      <header className="ai-ledger-history-provider">
        <span style={{ backgroundColor: line.color }} aria-hidden="true" />
        <h3>{line.label}</h3>
        {selected ? <div className="ai-ledger-chart-readout" aria-label={label}>
          <span className="ai-ledger-reading-date">{cursor === null && <span>Latest · </span>}<time dateTime={new Date(selected.at).toISOString()}>{dateTime.format(selected.at)}</time></span>
          <strong style={{ color: line.color }}>{Math.round(selected.percent)}%</strong>
        </div> : <span className="ai-ledger-note">No samples</span>}
      </header>
      <div className="ai-ledger-plot">
        <div aria-hidden="true" className="ai-ledger-y"><span>100%</span><span>50%</span><span>0%</span></div>
        <div className="ai-ledger-plot-area" role={samples.length ? 'slider' : undefined} tabIndex={samples.length ? 0 : undefined}
          aria-label={`${line.label} recorded usage over time`}
          aria-valuemin={samples.length ? 1 : undefined} aria-valuemax={samples.length || undefined}
          aria-valuenow={samples.length ? index + 1 : undefined}
          aria-valuetext={samples.length ? label : undefined}
          onFocus={event => { if (samples.length && event.currentTarget.matches(':focus-visible')) setCursor(current => current ?? samples.at(-1)!.at); }}
          onKeyDown={event => {
            if (!samples.length) return;
            const next = event.key === 'ArrowLeft' || event.key === 'ArrowDown' ? Math.max(index - 1, 0)
              : event.key === 'ArrowRight' || event.key === 'ArrowUp' ? Math.min(index + 1, samples.length - 1)
              : event.key === 'Home' ? 0 : event.key === 'End' ? samples.length - 1 : -1;
            if (next === -1) return;
            event.preventDefault();
            setCursor(samples[next].at);
          }}
          onPointerDown={event => {
            if (!samples.length || !event.isPrimary || event.button !== 0) return;
            if (event.pointerType === 'mouse') {
              gesture.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, mode: 'horizontal' };
              event.currentTarget.setPointerCapture(event.pointerId);
              selectAt(event);
            } else {
              // Wait for a tap or intentional horizontal movement. Do not prevent
              // the browser's native vertical scroll and pinch zoom.
              gesture.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, mode: 'pending' };
            }
          }}
          onPointerMove={event => {
            if (!samples.length) return;
            const g = gesture.current;
            if (!g) { if (event.pointerType === 'mouse') selectAt(event); return; }
            if (event.pointerId !== g.pointerId) return;
            if (g.mode === 'pending') {
              g.mode = historyGesture(event.clientX - g.x, event.clientY - g.y);
              if (g.mode === 'horizontal') event.currentTarget.setPointerCapture(event.pointerId);
            }
            if (g.mode === 'horizontal') selectAt(event);
          }}
          onPointerUp={event => {
            const g = gesture.current;
            if (!g || event.pointerId !== g.pointerId) return;
            const mode = g.mode === 'pending' ? historyGesture(event.clientX - g.x, event.clientY - g.y) : g.mode;
            if (mode !== 'vertical') selectAt(event);
            release(event);
          }}
          onPointerCancel={event => { if (gesture.current?.pointerId === event.pointerId) release(event); }}
          onLostPointerCapture={event => { if (gesture.current?.pointerId === event.pointerId) gesture.current = null; }}>
          <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
            {[0, H / 2, H].map(y => <line key={y} x1="0" x2={W} y1={y} y2={y} stroke="var(--color-card-border)" vectorEffect="non-scaling-stroke" />)}
            <Traces runs={runs} color={line.color} x={x} />
            {cursor !== null && selected !== null && <>
              <line x1={x(selected.at)} x2={x(selected.at)} y1="0" y2={H} stroke="var(--color-ink-muted)" vectorEffect="non-scaling-stroke" />
              <path d={`M${x(selected.at)},${H * (1 - selected.percent / 100)} h0.01`} stroke={line.color} strokeWidth="6" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
            </>}
          </svg>
        </div>
        <div className="ai-ledger-x" aria-hidden="true">
          {[start, start + duration / 2, now].map(at => <span key={at}>{day.format(at)}</span>)}
        </div>
      </div>
      {!samples.length && <p className="ai-ledger-note">No recorded samples in this period.</p>}
    </section>
  );
}

export function UsageHistoryChart({ series, metric, days, now }: Readonly<{
  series: HistorySeries[]; metric: HistoryMetric; days: number; now: number;
}>) {
  const start = now - days * 86_400_000;
  return (
    <div className="ai-ledger-chart">
      <div className="ai-ledger-history-caption">Last {days} days <span>Tap or drag to inspect</span></div>
      <div className="ai-ledger-history-grid">
        {series.map(line => <HistoryPanel key={line.id} line={line} metric={metric} start={start} now={now} />)}
      </div>
    </div>
  );
}
export function UsageSparkline({ series, metric, windowMs, now }: Readonly<{
  series: HistorySeries[]; metric: HistoryMetric; windowMs: number; now: number;
}>) {
  const start = now - windowMs;
  const x = (at: number) => (at - start) / windowMs * W;
  return (
    <div className={`ai-ledger-sparklines${series.length > 1 ? ' ai-ledger-sparklines--multiple' : ''}`}>
      {series.map(line => (
        <div key={line.id} data-provider={line.id}>
          {series.length > 1 && <span className="ai-ledger-sparkline-label" style={{ color: line.color }}>{line.label}</span>}
          <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="ai-ledger-sparkline" aria-hidden="true">
            {[0, H / 2, H].map(y => <line key={y} x1="0" x2={W} y1={y} y2={y} stroke="var(--color-card-border)" vectorEffect="non-scaling-stroke" />)}
            <Traces runs={historyRuns(line.points, metric, start, now)} color={line.color} x={x} />
          </svg>
        </div>
      ))}
    </div>
  );
}
