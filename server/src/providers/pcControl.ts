import { execFile } from 'node:child_process';
import path from 'node:path';
import { z } from 'zod';
import {
  pcAgentSessionSchema,
  pcControlDataSchema,
  type PcAction,
  type PcAgent,
  type PcAgentAction,
  type PcAgents,
  type PcAgentSession,
  type PcControlData,
} from '@personal-dashboard/shared';
import type { Provider } from '../scheduler.js';

/**
 * The Windows desktop's power state, and wake / shutdown / restart, through the always-on Raspberry
 * Pi's `pc` CLI (`scripts/pc-control/`). Only the Pi can wake the PC and tell "off" from "booting",
 * so this never talks to the PC directly. Two ways to reach `pc`:
 *
 * - `PC_CONTROL_SSH_HOST`: an SSH destination (usually a `~/.ssh/config` alias) on a dashboard that
 *   is not the Pi. The key the Pi accepts for it is locked to `pc-gate` (status / wake / shutdown /
 *   restart only), so this dashboard cannot run anything else there.
 * - `PC_CONTROL_COMMAND`: the path to `pc` when the dashboard runs on the Pi itself.
 *
 * It can also start and stop Claude Code / Codex remote control on the PC (the Pi's `pc-agent`),
 * so a session can be opened from the Claude or ChatGPT app without touching a terminal. Through
 * pc-gate those are the `agent-status` / `agent-start AGENT [FOLDER]` / `agent-stop AGENT [FOLDER]`
 * verbs; locally the same verbs run the `pc-agent` next to `pc`.
 */

export type PcControlTarget = { kind: 'ssh'; host: string } | { kind: 'local'; command: string };

export interface PcRunResult {
  stdout: string;
  /** null when the process could not be started or was killed. */
  code: number | null;
}

export type PcRunner = (args: string[], signal?: AbortSignal) => Promise<PcRunResult>;

export class PcActionError extends Error {
  constructor(readonly code: 'unreachable' | 'action-failed' | 'pc-control-unavailable' | 'invalid-folder') {
    super(code);
    this.name = 'PcActionError';
  }
}

const ACTION_TIMEOUT_MS = 30_000;
/** A pending action that never shows up in the PC's state (say, an app blocked the shutdown)
 * stops counting as pending after this, so the card goes back to normal. */
const PENDING_EXPIRY_MS = 10 * 60_000;
const FAST_REFRESH_MS = 5_000;
const NORMAL_REFRESH_MS = 30_000;

export function commandFor(target: PcControlTarget, args: string[]): { file: string; args: string[] } {
  if (target.kind === 'local') {
    const [verb, ...rest] = args;
    // pc-gate maps these onto pc-agent on the Pi; without it, call pc-agent ourselves.
    if (verb?.startsWith('agent-')) {
      const paths = target.command.startsWith('/') ? path.posix : path;
      return { file: paths.join(paths.dirname(target.command), 'pc-agent'), args: [verb.slice('agent-'.length), ...rest] };
    }
    return { file: target.command, args };
  }
  return {
    file: 'ssh',
    // BatchMode: never prompt (no password/host-key questions in a background server).
    args: ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5', target.host, ...args],
  };
}

export function createExecRunner(target: PcControlTarget): PcRunner {
  return (args, signal) =>
    new Promise((resolve) => {
      const { file, args: argv } = commandFor(target, args);
      execFile(file, argv, { signal, timeout: ACTION_TIMEOUT_MS, windowsHide: true }, (error, stdout) => {
        // `pc` reports failures as JSON on stdout with a non-zero exit, so keep stdout either way.
        const code = error ? (typeof error.code === 'number' ? error.code : null) : 0;
        resolve({ stdout: String(stdout), code });
      });
    });
}

/** `pc` prints one JSON object; ssh banners or warnings would come before it. */
export function lastJsonLine(stdout: string): unknown {
  const line = stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.startsWith('{'))
    .at(-1);
  if (!line) throw new Error('pc printed no JSON');
  return JSON.parse(line);
}

const rawStatusSchema = z.object({
  state: z.enum(['off', 'booting', 'online']),
  checkedAt: z.string(),
  ssh: z.object({ tailscale: z.boolean(), lan: z.boolean() }),
  host: z
    .object({
      ok: z.literal(true),
      host: z.string(),
      bootTime: z.string(),
      uptimeSec: z.number(),
      consoleUser: z.string().nullable(),
      locked: z.boolean(),
    })
    .nullable(),
});

const rawActionSchema = z.object({ ok: z.boolean(), error: z.string().optional() });

const rawAgentStatusSchema = z.object({ ok: z.literal(true), sessions: z.array(pcAgentSessionSchema) });

/** Only a claude.ai link is ever rendered as one: the text came off a terminal screen. */
const CLAUDE_URL = /^https:\/\/claude\.ai\/code[^\s"'<>]*$/;

/** A session is still getting going: worth polling fast to show it come up. */
function agentsBusy(sessions: PcAgentSession[]): boolean {
  return sessions.some((s) => s.phase === 'waking' || s.phase === 'starting');
}

type Pending = NonNullable<PcControlData['pendingAction']>;

/** Whether the PC's current state shows that the pending action happened. */
export function actionSettled(pending: Pending, status: z.infer<typeof rawStatusSchema>): boolean {
  switch (pending.action) {
    case 'wake':
      return status.state === 'online';
    case 'shutdown':
      return status.state === 'off';
    case 'restart':
      // Back up with a boot time after the request: it went down and came back.
      return status.host !== null && Date.parse(status.host.bootTime) > Date.parse(pending.requestedAt);
  }
}

export interface PcControlProvider extends Provider<PcControlData> {
  act(action: PcAction): Promise<void>;
  /** Start or stop remote control for `agent` in `folder` (null = the repos root; always, for Codex). */
  agent(action: PcAgentAction, agent: PcAgent, folder: string | null): Promise<void>;
}

export interface PcControlOptions {
  /** Folders the card offers Claude besides the root (config.json `pcControl.claudeFolders`). */
  claudeFolders?: string[];
  runner?: PcRunner;
  now?: () => Date;
}

export function createPcControlProvider(
  target: PcControlTarget | undefined,
  options: PcControlOptions = {},
): PcControlProvider {
  const claudeFolders = options.claudeFolders ?? [];
  const runner = options.runner ?? (target ? createExecRunner(target) : undefined);
  const now = options.now ?? (() => new Date());
  let pending: Pending | null = null;
  let lastState: PcControlData['state'] | null = null;
  let agentStarting = false;

  async function agentStatus(signal: AbortSignal): Promise<PcAgents | null> {
    if (!runner) return null;
    try {
      const { stdout } = await runner(['agent-status'], signal);
      const sessions = rawAgentStatusSchema
        .parse(lastJsonLine(stdout))
        .sessions.map((s) => ({ ...s, url: s.url && CLAUDE_URL.test(s.url) ? s.url : null }));
      agentStarting = agentsBusy(sessions);
      return { sessions, claudeFolders };
    } catch {
      // An older pc-gate without the agent verbs, or the Pi lacks pc-agent: power still works.
      agentStarting = false;
      return null;
    }
  }

  function currentPending(): Pending | null {
    if (pending && now().getTime() - Date.parse(pending.requestedAt) > PENDING_EXPIRY_MS) pending = null;
    return pending;
  }

  return {
    id: 'pc-control',
    schema: pcControlDataSchema,
    refreshMs: NORMAL_REFRESH_MS,
    // When the PC is off, `pc status` waits out two 2-second TCP probes; add the SSH hop.
    timeoutMs: 25_000,
    isConfigured: () => runner !== undefined,
    // Poll quickly while an action is under way, so the card follows the PC going down or up.
    nextRefreshMs: () => (currentPending() || agentStarting ? FAST_REFRESH_MS : NORMAL_REFRESH_MS),
    async fetch(signal) {
      if (!runner) throw new Error('pc-control is not configured');
      const [{ stdout }, agents] = await Promise.all([runner(['status'], signal), agentStatus(signal)]);
      const status = rawStatusSchema.parse(lastJsonLine(stdout));
      lastState = status.state;
      const stillPending = currentPending();
      if (stillPending && actionSettled(stillPending, status)) pending = null;
      return {
        state: status.state,
        checkedAt: status.checkedAt,
        reachableVia: status.ssh,
        host: status.host
          ? {
              host: status.host.host,
              bootTime: status.host.bootTime,
              uptimeSec: status.host.uptimeSec,
              consoleUser: status.host.consoleUser,
              locked: status.host.locked,
            }
          : null,
        pendingAction: currentPending(),
        agents,
      };
    },
    async act(action) {
      if (!runner) throw new PcActionError('pc-control-unavailable');
      const { stdout, code } = await runner([action]);
      let result: z.infer<typeof rawActionSchema>;
      try {
        result = rawActionSchema.parse(lastJsonLine(stdout));
      } catch {
        // No JSON at all: ssh to the Pi failed, or `pc` is missing there.
        throw new PcActionError('pc-control-unavailable');
      }
      if (!result.ok || code !== 0) {
        throw new PcActionError(result.error === 'unreachable' ? 'unreachable' : 'action-failed');
      }
      pending = { action, requestedAt: now().toISOString() };
    },
    async agent(action, agent, folder) {
      if (!runner) throw new PcActionError('pc-control-unavailable');
      // Codex runs one app server per machine; Claude only in the root or a configured folder.
      if (folder !== null && (agent !== 'claude' || !claudeFolders.includes(folder))) {
        throw new PcActionError('invalid-folder');
      }
      const verb = `agent-${action}`;
      const { stdout, code } = await runner(folder === null ? [verb, agent] : [verb, agent, folder]);
      let result: z.infer<typeof rawActionSchema>;
      try {
        result = rawActionSchema.parse(lastJsonLine(stdout));
      } catch {
        throw new PcActionError('pc-control-unavailable');
      }
      if (!result.ok || code !== 0) throw new PcActionError('action-failed');
      if (action === 'start') {
        agentStarting = true;
        // The Pi wakes the PC first if it's off: show that on the power side of the card too.
        if (lastState !== 'online' && !currentPending()) pending = { action: 'wake', requestedAt: now().toISOString() };
      }
    },
  };
}
