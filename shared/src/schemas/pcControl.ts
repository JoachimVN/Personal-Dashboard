import { z } from 'zod';

/**
 * The Windows desktop as seen from the always-on Raspberry Pi (`scripts/pc-control/pc status`).
 * `booting` means the network card answers on the LAN but SSH does not yet.
 */
export const PC_STATES = ['off', 'booting', 'online'] as const;
export const PC_ACTIONS = ['wake', 'shutdown', 'restart'] as const;

export const pcHostSchema = z.object({
  host: z.string(),
  bootTime: z.string(),
  uptimeSec: z.number(),
  /** Null at the Windows sign-in screen: nobody is logged in. */
  consoleUser: z.string().nullable(),
  /** The lock or sign-in screen is showing. */
  locked: z.boolean(),
});

export const pcControlDataSchema = z.object({
  state: z.enum(PC_STATES),
  checkedAt: z.string(),
  reachableVia: z.object({ tailscale: z.boolean(), lan: z.boolean() }),
  /** Only while online; null if the status call itself failed. */
  host: pcHostSchema.nullable(),
  /** The last action sent from this dashboard, kept until the PC's state reflects it. */
  pendingAction: z
    .object({ action: z.enum(PC_ACTIONS), requestedAt: z.string() })
    .nullable(),
});

export type PcState = (typeof PC_STATES)[number];
export type PcAction = (typeof PC_ACTIONS)[number];
export type PcHost = z.infer<typeof pcHostSchema>;
export type PcControlData = z.infer<typeof pcControlDataSchema>;
