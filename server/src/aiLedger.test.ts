import { describe, expect, it } from 'vitest';
import type { RecoveryPending, UsageHistoryPoint } from '@personal-dashboard/shared';
import { groupRecoverySchedule } from '../../client/src/sections/ai/recoverySchedule';
import { historyGesture, historyRuns, nearestHistoryIndex } from '../../client/src/sections/ai/usageHistory';

const base = Date.parse('2026-12-28T12:00:00Z');
const iso = (minutes: number) => new Date(base + minutes * 60_000).toISOString();

describe('AI capacity ledger', () => {
  it('selects only the nearest real sample and distinguishes vertical scroll from horizontal scrub', () => {
    const points = [{ at: 10, percent: 5 }, { at: 20, percent: 15 }, { at: 100, percent: 90 }];
    expect(nearestHistoryIndex(points, 0)).toBe(0);
    expect(nearestHistoryIndex(points, 16)).toBe(1);
    expect(nearestHistoryIndex(points, 60)).toBe(1);
    expect(nearestHistoryIndex(points, 61)).toBe(2);
    expect(nearestHistoryIndex(points, 200)).toBe(2);
    expect(nearestHistoryIndex([], 5)).toBe(-1);
    expect(historyGesture(4, 3)).toBe('pending');
    expect(historyGesture(-30, 9)).toBe('horizontal');
    expect(historyGesture(5, -30)).toBe('vertical');
    expect(historyGesture(12, 12)).toBe('vertical');
  });

  it('groups ordinary waits by their own deadline and keeps overdue and exceptional rows actionable', () => {
    const wait = (id: string, minutes: number | null, overlays: string[] = []): RecoveryPending => ({
      interruptionId: id, threadId: id, name: null, state: 'waiting_reset', overlays,
      detectedAt: base / 1000, resetAt: minutes === null ? null : base / 1000 + minutes * 60,
      nextRetryAt: null, canCancel: true, canRetry: false,
    });
    const early = wait('early', 30);
    const same = wait('same', 30);
    const later = wait('later', 90);
    const overdue = wait('overdue', 0);
    const unknown = wait('unknown', null);
    const held = wait('held', 30, ['held']);
    expect(groupRecoverySchedule([later, early, overdue, same, unknown, held], base)).toEqual({
      scheduled: [[base + 30 * 60_000, [early, same]], [base + 90 * 60_000, [later]]],
      unscheduled: [overdue, unknown, held],
    });
  });

  it('keeps real timestamps and breaks the trace across missing points, resets and long gaps', () => {
    const point = (minute: number, used?: number, reset?: number): UsageHistoryPoint => ({
      at: iso(minute), fiveHourUsedPercent: used, fiveHourResetsAt: reset === undefined ? undefined : iso(reset),
    });
    const runs = historyRuns([
      point(0, 10), point(10, 15), point(20), point(30, 60, 35), point(40, 5),
      point(50, 8), point(140, 35), point(150, 40),
    ], 'fiveHourUsedPercent', base, base + 150 * 60_000);
    expect(runs.map(run => run.map(({ at, percent }) => [(at - base) / 60_000, percent]))).toEqual([
      [[0, 10], [10, 15]], [[30, 60]], [[40, 5], [50, 8]], [[140, 35], [150, 40]],
    ]);
  });
});
