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

export function UsageHistoryChart({ series, metric, days, now }: Readonly<{
  series: HistorySeries[]; metric: HistoryMetric; days: number; now: number;
}>) {
  const [isolated, setIsolated] = useState<string | null>(null);
  const [cursor, setCursor] = useState<number | null>(null);
  const duration = days * 86_400_000;
  const start = now - duration;
  const x = (at: number) => (at - start) / duration * W;
  const traces = useMemo(() => series.map((line, index) => ({
    ...line,
    dashed: index === 1,
    runs: historyRuns(line.points, metric, start, now),
  })), [series, metric, start, now]);
  const visible = traces.filter(line => isolated === null || isolated === line.id);
  const times = [...new Set(visible.flatMap(line => line.runs.flat().map(point => point.at)))].sort((a, b) => a - b);
  const selected = times.length && cursor !== null ? times.reduce((best, at) =>
    Math.abs(at - cursor) < Math.abs(best - cursor) ? at : best,
  ) : null;
  const readings = selected === null ? [] : visible.flatMap(line => {
    const sample = line.runs.flat().find(point => point.at === selected);
    return sample ? [{ ...line, sample }] : [];
  });
  const label = selected === null ? 'Use arrow keys to explore recorded samples' :
    `${dateTime.format(selected)} · ${readings.map(line => `${line.label} ${Math.round(line.sample.percent)}%`).join(' · ')}`;

  return (
    <div className="ai-ledger-chart">
      <div role="group" className="ai-ledger-legend" aria-label="Isolate a provider">
        {traces.map(line => (
          <button key={line.id} type="button" aria-pressed={isolated === null || isolated === line.id}
            onClick={() => { setIsolated(current => current === line.id ? null : line.id); setCursor(null); }}
            disabled={line.runs.length === 0}>
            <span aria-hidden="true" style={{ borderColor: line.color, borderTopStyle: line.dashed ? 'dashed' : 'solid' }} />
            {line.label}{line.runs.length === 0 && ' · No samples'}
          </button>
        ))}
        <span className="ai-ledger-note">Last {days} days</span>
      </div>
      {times.length === 0 ? <p className="ai-ledger-note">No usage samples in this period.</p> : (
        <>
          <div className="ai-ledger-plot">
            <div aria-hidden="true" className="ai-ledger-y"><span>100%</span><span>50%</span><span>0%</span></div>
            <div className="ai-ledger-plot-area" role="slider" tabIndex={0} aria-label="Recorded usage over time"
              aria-valuemin={1} aria-valuemax={times.length}
              aria-valuenow={selected === null ? times.length : times.indexOf(selected) + 1} aria-valuetext={label}
              onFocus={() => setCursor(current => current ?? times.at(-1)!)}
              onBlur={() => setCursor(null)}
              onKeyDown={event => {
                const index = selected === null ? times.length - 1 : times.indexOf(selected);
                const next = event.key === 'ArrowLeft' || event.key === 'ArrowDown' ? Math.max(index - 1, 0)
                  : event.key === 'ArrowRight' || event.key === 'ArrowUp' ? Math.min(index + 1, times.length - 1)
                  : event.key === 'Home' ? 0 : event.key === 'End' ? times.length - 1 : -1;
                if (next === -1) return;
                event.preventDefault();
                setCursor(times[next]);
              }}>
              <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true"
                onPointerDown={event => {
                  const rect = event.currentTarget.getBoundingClientRect();
                  setCursor(start + (event.clientX - rect.left) / rect.width * duration);
                }}
                onPointerMove={event => {
                  if (event.pointerType !== 'mouse') return;
                  const rect = event.currentTarget.getBoundingClientRect();
                  setCursor(start + (event.clientX - rect.left) / rect.width * duration);
                }}
                onPointerLeave={event => {
                  if (event.pointerType === 'mouse' && document.activeElement !== event.currentTarget.parentElement) setCursor(null);
                }}>
                {[0, H / 2, H].map(y => <line key={y} x1="0" x2={W} y1={y} y2={y} stroke="var(--color-card-border)" vectorEffect="non-scaling-stroke" />)}
                {visible.map(line => <Traces key={line.id} runs={line.runs} color={line.color} x={x} dashed={line.dashed} />)}
                {selected !== null && <line x1={x(selected)} x2={x(selected)} y1="0" y2={H} stroke="var(--color-ink-muted)" vectorEffect="non-scaling-stroke" />}
              </svg>
            </div>
            <div className="ai-ledger-x" aria-hidden="true">
              {[start, start + duration / 2, now].map(at => <span key={at}>{day.format(at)}</span>)}
            </div>
          </div>
          <p className="ai-ledger-chart-readout">{selected === null ? 'Each provider’s own rolling window' : label}</p>
        </>
      )}
    </div>
  );
}

export function UsageSparkline({ series, metric, windowMs, now }: Readonly<{
  series: HistorySeries[]; metric: HistoryMetric; windowMs: number; now: number;
}>) {
  const start = now - windowMs;
  const x = (at: number) => (at - start) / windowMs * W;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="ai-ledger-sparkline" aria-hidden="true">
      {[0, H / 2, H].map(y => <line key={y} x1="0" x2={W} y1={y} y2={y} stroke="var(--color-card-border)" vectorEffect="non-scaling-stroke" />)}
      {series.map((line, index) => <Traces key={line.id} runs={historyRuns(line.points, metric, start, now)}
        color={line.color} dashed={index === 1} x={x} />)}
    </svg>
  );
}
