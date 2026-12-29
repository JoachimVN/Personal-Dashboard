import type { UsageHistoryPoint } from '@personal-dashboard/shared';

export type HistoryMetric = 'fiveHourUsedPercent' | 'weeklyUsedPercent' | 'modelWeeklyUsedPercent';

export type HistorySample = { at: number; percent: number };

export function historyRuns(points: UsageHistoryPoint[], metric: HistoryMetric, start: number, end: number) {
  const sorted = points.map(point => ({ at: Date.parse(point.at), point }))
    .filter(({ at }) => at >= start && at <= end)
    .sort((a, b) => a.at - b.at);
  const intervals = sorted.slice(1).map(({ at }, index) => at - sorted[index].at)
    .filter(delta => delta > 0).sort((a, b) => a - b);
  const cadence = intervals[Math.floor((intervals.length - 1) / 2)] ?? 0;
  const gap = Math.min(3 * 3600_000, cadence * 3);
  const resetField = metric === 'fiveHourUsedPercent' ? 'fiveHourResetsAt'
    : metric === 'weeklyUsedPercent' ? 'weeklyResetsAt' : null;
  const result: HistorySample[][] = [];
  let run: HistorySample[] | undefined;
  let previousReset = NaN;

  for (const { at, point } of sorted) {
    const percent = point[metric];
    if (percent === undefined) {
      run = undefined;
      previousReset = NaN;
      continue;
    }
    const prior = run?.at(-1);
    const observedReset = prior && ((prior.percent > 0 && percent === 0) || prior.percent - percent >= 40);
    const reportedReset = prior && previousReset > prior.at && previousReset <= at;
    if (!run || observedReset || reportedReset || (prior && at - prior.at > gap)) {
      run = [];
      result.push(run);
    }
    run.push({ at, percent });
    previousReset = resetField ? Date.parse(point[resetField] ?? '') : NaN;
  }
  return result;
}

/** Pick the nearest real recorded sample. The history runs are chronologically sorted;
 * a binary search keeps repeated mobile drag updates inexpensive. */
export function nearestHistoryIndex(samples: readonly HistorySample[], target: number): number {
  if (!samples.length) return -1;
  let low = 0;
  let high = samples.length - 1;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (samples[mid].at < target) low = mid + 1;
    else high = mid;
  }
  return low > 0 && target - samples[low - 1].at <= samples[low].at - target ? low - 1 : low;
}

export function historyGesture(dx: number, dy: number): 'pending' | 'horizontal' | 'vertical' {
  const x = Math.abs(dx), y = Math.abs(dy);
  if (Math.max(x, y) < 7) return 'pending';
  return x > y ? 'horizontal' : 'vertical';
}
