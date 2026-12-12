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

/** Folder names Claude can be started in on the PC: a plain name directly under the PC's repos
 * root (no separators or ".."). The Pi's pc-gate and pc-agent check the same pattern. */
export const PC_CLAUDE_FOLDER_PATTERN = /^(?!.*\.\.)[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
/** Coding agents the Pi can start in remote-control mode on the PC. Codex's is one app server per
 * machine (no folder); Claude's runs per folder. */
export const PC_AGENTS = ['claude', 'codex'] as const;
export const PC_AGENT_PHASES = ['waking', 'starting', 'running', 'ended', 'stopped'] as const;
export const PC_AGENT_ACTIONS = ['start', 'stop'] as const;

/** One remote-control session the Pi started on the PC (`pc-agent status`). */
export const pcAgentSessionSchema = z.object({
  agent: z.enum(PC_AGENTS),
  /** Null = the repos root itself (always, for Codex). */
  folder: z.string().nullable(),
  /** waking: the Pi is waiting for the PC; starting: SSH is about to connect; running: remote
   * control is up (or at least was started); ended: it exited on its own. */
  phase: z.enum(PC_AGENT_PHASES),
  /** When the phase last changed. */
  since: z.string(),
  /** A claude.ai/code link Claude's Remote Control printed, while running. */
  url: z.string().nullable(),
  /** The last line on its screen, to show why it ended (or a pairing prompt). */
  lastLine: z.string().nullable(),
});

export const pcAgentsSchema = z.object({
  sessions: z.array(pcAgentSessionSchema),
  /** The folders the card offers Claude (config.json `pcControl.claudeFolders`), besides the root. */
  claudeFolders: z.array(z.string()),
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
  /** Claude Code / Codex remote control on the PC; null when the Pi can't report it (an older pc-gate). */
  agents: pcAgentsSchema.nullable(),
});

export type PcState = (typeof PC_STATES)[number];
export type PcAction = (typeof PC_ACTIONS)[number];
export type PcHost = z.infer<typeof pcHostSchema>;
export type PcControlData = z.infer<typeof pcControlDataSchema>;
export type PcAgent = (typeof PC_AGENTS)[number];
export type PcAgentPhase = (typeof PC_AGENT_PHASES)[number];
export type PcAgentAction = (typeof PC_AGENT_ACTIONS)[number];
export type PcAgentSession = z.infer<typeof pcAgentSessionSchema>;
export type PcAgents = z.infer<typeof pcAgentsSchema>;
