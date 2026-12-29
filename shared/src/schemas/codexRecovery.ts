import { z } from 'zod';

export const RECOVERY_ID = /^[a-fA-F0-9]{64}$/;
export const RECOVERY_THREAD_ID = /^[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}$/;
export const recoveryActionSchema = z.enum(['pause', 'resume', 'cancel', 'retry']);
export const recoveryPendingSchema = z.object({
  interruptionId: z.string().regex(RECOVERY_ID),
  threadId: z.string().regex(RECOVERY_THREAD_ID),
  name: z.string().nullable(),
  state: z.string(),
  overlays: z.array(z.string()),
  detectedAt: z.number().finite(),
  resetAt: z.number().finite().nullable(),
  nextRetryAt: z.number().finite().nullable(),
  canCancel: z.boolean(),
  canRetry: z.boolean(),
});

export const recoveryLiveAccountSchema = z.object({
  checkedAt: z.string().datetime(),
  fiveHourUsedPercent: z.number().min(0).max(100),
  weeklyUsedPercent: z.number().min(0).max(100),
  ordinaryUsageAllowed: z.boolean(),
});

export const codexRecoveryDataSchema = z.object({
  checkedAt: z.string().datetime(),
  enabled: z.boolean(),
  observeOnly: z.boolean(),
  watcherRunning: z.boolean(),
  watcherTicking: z.boolean(),
  recoverUsageLimit: z.boolean(),
  pending: z.array(recoveryPendingSchema),
  earlyRecheckEnabled: z.boolean(),
  liveAccount: recoveryLiveAccountSchema.nullable(),
  lastEarlyRecheck: z.object({ at: z.string().datetime(), count: z.number().int().nonnegative() }).nullable(),
});

export type RecoveryAction = z.infer<typeof recoveryActionSchema>;
export type RecoveryPending = z.infer<typeof recoveryPendingSchema>;
export type RecoveryLiveAccount = z.infer<typeof recoveryLiveAccountSchema>;
export type CodexRecoveryData = z.infer<typeof codexRecoveryDataSchema>;
