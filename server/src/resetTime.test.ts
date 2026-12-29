import { describe, expect, it } from 'vitest';
import { describeReset, quotaReportPredatesElapsedReset } from '../../client/src/sections/ai/resetTime';

const local = (reset: string, now: string, zone = 'America/Chicago') =>
  describeReset(reset, Date.parse(now), 'en-US', zone);

describe('local quota reset labels', () => {
  it('uses local clock time, short countdown and no date on the same local day', () => {
    expect(local('2026-12-27T02:40:00Z', '2026-12-27T01:25:00Z')).toEqual({
      clock: '8:40 PM', countdown: '1h 15m', elapsed: false,
    });
  });
  it('shows date across local midnight even when both timestamps are the same UTC day', () => {
    expect(local('2026-12-27T06:10:00Z', '2026-12-27T05:50:00Z')).toMatchObject({
      clock: 'Sun Dec 27 12:10 AM', countdown: '20m',
    });
  });
  it('shows short-window tomorrow without a date and concise weekly dates', () => {
    const now = Date.parse('2026-12-27T05:50:00Z');
    expect(describeReset('2026-12-27T06:10:00Z', now, 'en-US', 'America/Chicago', 'short')).toMatchObject({
      clock: 'Tomorrow 12:10 AM', countdown: '20m',
    });
    expect(describeReset('2027-01-02T22:00:00Z', now, 'en-US', 'America/Chicago', 'weekly')).toMatchObject({
      clock: 'Sat Jan 2 4:00 PM', countdown: null,
    });
    expect(describeReset('2026-12-27T05:55:00Z', now, 'en-US', 'America/Chicago', 'weekly')).toMatchObject({
      clock: 'Today 11:55 PM', countdown: '5m',
    });
  });
  it('uses elapsed duration across both DST transitions', () => {
    expect(local('2027-03-14T08:30:00Z', '2027-03-14T07:30:00Z')).toMatchObject({ clock: '3:30 AM', countdown: '1h' });
    expect(local('2027-11-07T07:30:00Z', '2027-11-07T06:30:00Z')).toMatchObject({ clock: '1:30 AM', countdown: '1h' });
  });
  it('omits far countdowns and suppresses elapsed countdowns', () => {
    expect(local('2026-12-31T01:00:00Z', '2026-12-27T01:00:00Z')?.countdown).toBeNull();
    expect(local('2026-12-27T01:00:00Z', '2026-12-27T01:00:00Z')).toMatchObject({ elapsed: true, countdown: null });
  });
  it('handles unavailable and under-minute windows', () => {
    expect(describeReset(null)).toBeNull();
    expect(describeReset('invalid')).toBeNull();
    expect(local('2026-12-27T01:00:01Z', '2026-12-27T01:00:00Z')?.countdown).toBe('1m');
  });
  it('marks an elapsed last-known report stale without pretending the next reset is known', () => {
    const now = Date.parse('2026-12-27T03:03:00Z');
    const reset = '2026-12-27T03:00:00Z';
    expect(describeReset(reset, now, 'en-US', 'America/Chicago', 'short')).toEqual({ clock: '9:00 PM', countdown: null, elapsed: true });
    expect(quotaReportPredatesElapsedReset('2026-12-27T02:57:20Z', [reset], now)).toBe(true);
    expect(quotaReportPredatesElapsedReset('2026-12-27T03:04:26Z', [reset], now)).toBe(false);
    expect(quotaReportPredatesElapsedReset('2026-12-27T02:57:20Z', ['2026-12-27T08:00:00Z'], now)).toBe(false);
  });

});
