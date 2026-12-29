import type { RecoveryPending } from '@personal-dashboard/shared';

const quotaStates = new Set(['waiting_reset', 'waiting_poll', 'waiting_for_usage']);
export function normalQuotaWait(row: RecoveryPending) {
  return quotaStates.has(row.state) && row.overlays.length === 0;
}

/** Normal rows show the newest known interruption per exact conversation.
 * Older records remain intact in the native watcher. Only a distinct older
 * exceptional state needs a dashboard entry; equality of detection timestamps
 * is not enough to claim either interruption is newer. */
export function groupRows(rows: RecoveryPending[]) {
  const current: RecoveryPending[] = [];
  const olderExceptions: RecoveryPending[] = [];
  const seen = new Map<string, RecoveryPending[]>();
  const sameState = (a: RecoveryPending, b: RecoveryPending) =>
    a.state === b.state && [...a.overlays].sort().join("|") === [...b.overlays].sort().join("|");
  for (const row of [...rows].sort((a, b) => b.detectedAt - a.detectedAt)) {
    const newer = seen.get(row.threadId) ?? [];
    if (newer.some(item => item.detectedAt > row.detectedAt)) {
      if (!normalQuotaWait(row) && !newer.some(item => sameState(item, row))) {
        olderExceptions.push(row);
        newer.push(row);
        seen.set(row.threadId, newer);
      }
    } else {
      current.push(row);
      newer.push(row);
      seen.set(row.threadId, newer);
    }
  }
  return { current, olderExceptions };
}
