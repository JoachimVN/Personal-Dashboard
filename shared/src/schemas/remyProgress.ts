import { z } from 'zod';

const iso = z.iso.datetime();
const eventId = z.string().regex(/^[a-f0-9]{24}$/);
const actor = z.enum(['Remy', 'Claude', 'Codex', 'Helper']);
const title = z.string().min(1).max(120);

export const remyHandoffSchema = z.object({
  id: eventId,
  at: iso.nullable(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  from: actor,
  to: z.array(actor).max(4),
  topic: title,
  askedForReply: z.boolean(),
}).strict();

export const remyProofSchema = z.object({
  id: eventId,
  kind: z.enum(['fixture-passed', 'capture-produced', 'pack-built']),
  label: title,
  at: iso,
}).strict();

/** Selected project evidence only. No assistant transcript or live agent-status claims. */
export const remySnapshotSchema = z.object({
  version: z.literal(1),
  observedAt: iso,
  handoffs: z.array(remyHandoffSchema).max(20),
  nativeCopies: z.array(z.number().int().min(1).max(3)).max(3).nullable(),
  proofs: z.array(remyProofSchema).max(18),
  partial: z.boolean(),
}).strict();

export const remyDataSchema = z.object({
  freshness: z.enum(['fresh', 'last-known', 'unavailable']),
  attemptedAt: iso.nullable(),
  snapshot: remySnapshotSchema.nullable(),
}).strict();

export type RemyHandoff = z.infer<typeof remyHandoffSchema>;
export type RemyProof = z.infer<typeof remyProofSchema>;
export type RemySnapshot = z.infer<typeof remySnapshotSchema>;
export type RemyData = z.infer<typeof remyDataSchema>;
