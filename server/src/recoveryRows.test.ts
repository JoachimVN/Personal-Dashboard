import { describe, expect, it } from 'vitest';
import type { RecoveryPending } from '@personal-dashboard/shared';
import { groupRows } from '../../client/src/sections/ai/recoveryRows';

const row = (threadId: string, detectedAt: number, state = 'waiting_reset', overlays: string[] = []): RecoveryPending => ({
  interruptionId: `${threadId}-${detectedAt}`, threadId, name: threadId, state, overlays, detectedAt,
  resetAt: 200, nextRetryAt: 201, canCancel: true, canRetry: true,
});

describe('recovery display groups', () => {
  it('only groups older records of the same exact conversation, retaining distinct tasks', () => {
    const older = row('a', 10), newer = row('a', 20), other = row('b', 10);
    expect(groupRows([older, other, newer])).toEqual({ current: [newer, other], olderExceptions: [] });
  });
  it('keeps distinct exceptional states accessible and equal-time records visible', () => {
    const current = row('a', 20), tied = row('a', 20), held = row('a', 10, 'waiting_reset', ['held']), failed = row('a', 5, 'waiting_backoff');
    expect(groupRows([held, failed, current, tied])).toEqual({ current: [current, tied], olderExceptions: [held, failed] });
  });
});
