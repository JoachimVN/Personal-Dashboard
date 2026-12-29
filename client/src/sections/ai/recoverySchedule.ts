import type { RecoveryPending } from '@personal-dashboard/shared';
import { normalQuotaWait } from './recoveryRows';

export function groupRecoverySchedule(rows: RecoveryPending[], now: number) {
  const groups = new Map<number, RecoveryPending[]>();
  const unscheduled: RecoveryPending[] = [];
  for (const row of rows) {
    const at = row.resetAt === null ? NaN : row.resetAt * 1000;
    if (!normalQuotaWait(row) || !Number.isFinite(at) || at <= now || at > 8.64e15) {
      unscheduled.push(row);
      continue;
    }
    const group = groups.get(at) ?? [];
    group.push(row);
    groups.set(at, group);
  }
  return { scheduled: [...groups].sort(([a], [b]) => a - b), unscheduled };
}
