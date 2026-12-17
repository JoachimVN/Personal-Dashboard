import { z } from 'zod';

export const palworldWorldIdSchema = z.string().regex(/^[0-9a-fA-F]{32}$/);
export const palworldWorldsSchema = z.array(z.object({ id: palworldWorldIdSchema, name: z.string().trim().min(1).max(120) }));
const job = z.discriminatedUnion('phase', [
  z.object({ phase: z.literal('idle') }),
  // Palworld is open on the PC without a world loaded (title screen, or a friend's world).
  z.object({ phase: z.literal('game-open') }),
  // A world opened in the game itself, not by the dashboard, so there is no invite code yet.
  z.object({ phase: z.literal('in-game'), worldId: palworldWorldIdSchema }),
  z.object({ phase: z.enum(['waking', 'sign-in', 'starting', 'stopping']), worldId: palworldWorldIdSchema }),
  z.object({
    phase: z.literal('failed'),
    worldId: palworldWorldIdSchema,
    reason: z.enum([
      'request-expired', 'already-running', 'launch-timeout', 'screen-unrecognized',
      'input-interrupted', 'invite-unreadable', 'world-ambiguous', 'worker-error', 'unsafe-spawn', 'stop-unverified',
    ]).optional(),
    canStop: z.boolean().optional(),
  }),
  z.object({
    phase: z.literal('ready'),
    worldId: palworldWorldIdSchema,
    code: z.string().regex(/^[0-9a-zA-Z-]{4,24}$/),
    canStop: z.boolean().optional(),
  }),
]);

export const palworldHostSchema = z.object({ worlds: palworldWorldsSchema, job });
export const palworldHostResponseSchema = palworldHostSchema.extend({ canHost: z.boolean() });
export type PalworldHost = z.infer<typeof palworldHostSchema>;
