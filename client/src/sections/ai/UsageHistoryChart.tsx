import { useMemo, useState } from 'react';
import type { UsageHistoryPoint } from '@personal-dashboard/shared';
import { historyRuns, type HistoryMetric, type HistorySample } from './usageHistory';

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

function HistoryPanel({ line, metric, start, now }: Readonly<{
  line: HistorySeries; metric: HistoryMetric; start: number; now: number;
}>) {
  const [cursor, setCursor] = useState<number | null>(null);
  const duration = now - start;
  const x = (at: number) => (at - start) / duration * W;
  const runs = useMemo(() => historyRuns(line.points, metric, start, now), [line.points, metric, start, now]);
  const samples = runs.flat();
  const times = samples.map(point => point.at);
  const selected = samples.length && cursor !== null ? samples.reduce((best, point) =>
    Math.abs(point.at - cursor) < Math.abs(best.at - cursor) ? point : best,
  ) : null;
  const label = selected === null ? 'Use arrow keys to explore recorded samples' :
    `${dateTime.format(selected.at)} · ${Math.round(selected.percent)}% used`;
  return (
    <section className="ai-ledger-history-panel" data-provider={line.id} aria-label={`${line.label} usage history`}>
      <header className="ai-ledger-history-provider">
        <span style={{ backgroundColor: line.color }} aria-hidden="true" />
        <h3>{line.label}</h3>
        {!samples.length && <span className="ai-ledger-note">No samples</span>}
      </header>
      <div className="ai-ledger-plot">
        <div aria-hidden="true" className="ai-ledger-y"><span>100%</span><span>50%</span><span>0%</span></div>
        <div className="ai-ledger-plot-area" role={samples.length ? 'slider' : undefined} tabIndex={samples.length ? 0 : undefined}
          aria-label={`${line.label} recorded usage over time`}
          aria-valuemin={samples.length ? 1 : undefined} aria-valuemax={samples.length || undefined}
          aria-valuenow={samples.length ? selected === null ? samples.length : times.indexOf(selected.at) + 1 : undefined}
          aria-valuetext={samples.length ? label : undefined}
          onFocus={() => { if (samples.length) setCursor(current => current ?? times.at(-1)!); }}
          onBlur={() => setCursor(null)}
          onKeyDown={event => {
            if (!samples.length) return;
            const index = selected === null ? times.length - 1 : times.indexOf(selected.at);
            const next = event.key === 'ArrowLeft' || event.key === 'ArrowDown' ? Math.max(index - 1, 0)
              : event.key === 'ArrowRight' || event.key === 'ArrowUp' ? Math.min(index + 1, times.length - 1)
              : event.key === 'Home' ? 0 : event.key === 'End' ? times.length - 1 : -1;
            if (next === -1) return;
            event.preventDefault();
            setCursor(times[next]);
          }}>
          <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true"
            onPointerDown={event => {
              if (!samples.length) return;
              const rect = event.currentTarget.getBoundingClientRect();
              setCursor(start + (event.clientX - rect.left) / rect.width * duration);
            }}
            onPointerMove={event => {
              if (!samples.length || event.pointerType !== 'mouse') return;
              const rect = event.currentTarget.getBoundingClientRect();
              setCursor(start + (event.clientX - rect.left) / rect.width * duration);
            }}
            onPointerLeave={event => {
              if (event.pointerType === 'mouse' && document.activeElement !== event.currentTarget.parentElement) setCursor(null);
            }}>
            {[0, H / 2, H].map(y => <line key={y} x1="0" x2={W} y1={y} y2={y} stroke="var(--color-card-border)" vectorEffect="non-scaling-stroke" />)}
            <Traces runs={runs} color={line.color} x={x} />
            {selected !== null && <>
              <line x1={x(selected.at)} x2={x(selected.at)} y1="0" y2={H} stroke="var(--color-ink-muted)" vectorEffect="non-scaling-stroke" />
              <path d={`M${x(selected.at)},${H * (1 - selected.percent / 100)} h0.01`} stroke={line.color} strokeWidth="5" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
            </>}
          </svg>
        </div>
        <div className="ai-ledger-x" aria-hidden="true">
          {[start, start + duration / 2, now].map(at => <span key={at}>{day.format(at)}</span>)}
        </div>
      </div>
      <p className="ai-ledger-chart-readout">{selected === null ? (samples.length ? '' : 'No recorded samples in this period.') : label}</p>
    </section>
  );
}

export function UsageHistoryChart({ series, metric, days, now }: Readonly<{
  series: HistorySeries[]; metric: HistoryMetric; days: number; now: number;
}>) {
  const start = now - days * 86_400_000;
  return (
    <div className="ai-ledger-chart">
      <div className="ai-ledger-history-caption">Last {days} days <span>Same scale · 0–100%</span></div>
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
