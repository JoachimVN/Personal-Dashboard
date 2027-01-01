import { z } from 'zod';

export const palworldWorldIdSchema = z.string().regex(/^[0-9a-fA-F]{32}$/);
export const palworldWorldsSchema = z.array(z.object({ id: palworldWorldIdSchema, name: z.string().trim().min(1).max(120) }));
const timestamp = z.number().min(0).max(1e11);
const playerName = z.string().min(1).max(120);
const session = z.object({
  id: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  started_at: timestamp,
  ended_at: z.null(),
  saved_at: timestamp.nullable(),
  players: z.array(z.object({ id: palworldWorldIdSchema, name: playerName, joined_at: timestamp })).max(32),
  events: z.array(z.object({ player: palworldWorldIdSchema, name: playerName, kind: z.enum(['joined', 'left']), at: timestamp })).max(24),
});
const reason = z.enum([
  'request-expired', 'already-running', 'launch-timeout', 'screen-unrecognized',
  'input-interrupted', 'invite-unreadable', 'world-ambiguous', 'worker-error', 'unsafe-spawn', 'stop-unverified',
]);
const job = z.discriminatedUnion('phase', [
  z.object({ phase: z.literal('idle') }),
  // Palworld is open on the PC without a world loaded (title screen, or a friend's world).
  z.object({ phase: z.literal('game-open') }),
  z.object({ phase: z.literal('in-game'), worldId: palworldWorldIdSchema, session: session.optional(), reason: reason.optional() }),
  z.object({ phase: z.enum(['waking', 'sign-in', 'starting', 'stopping']), worldId: palworldWorldIdSchema, session: session.optional() }),
  z.object({
    phase: z.literal('failed'),
    worldId: palworldWorldIdSchema,
    reason: reason.optional(),
    canStop: z.boolean().optional(),
    session: session.optional(),
  }),
  z.object({
    phase: z.literal('ready'),
    worldId: palworldWorldIdSchema,
    code: z.string().regex(/^[0-9a-zA-Z-]{4,24}$/),
    canStop: z.boolean().optional(),
    session: session.optional(),
  }),
]);

export const palworldHostSchema = z.object({ worlds: palworldWorldsSchema, job, canHost: z.boolean().optional() });
export const palworldHostResponseSchema = palworldHostSchema.extend({ canHost: z.boolean() });
export type PalworldHost = z.infer<typeof palworldHostSchema>;
