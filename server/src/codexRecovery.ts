import { Router, type Request } from 'express';
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { z } from 'zod';
import {
  RECOVERY_ID, RECOVERY_THREAD_ID, recoveryActionSchema, codexRecoveryDataSchema,
  type RecoveryAction, type RecoveryPending, type CodexRecoveryData, type RecoveryLiveAccount,
} from '@personal-dashboard/shared';
import { lastJsonLine, type PcRunner } from './providers/pcControl.js';
import { codexAccountSnapshot, type CodexAccountObservation } from './providers/aiUsage/codexAccount.js';

const rawPending = z.object({
  interruption_id: z.string().regex(RECOVERY_ID),
  thread_id: z.string().regex(RECOVERY_THREAD_ID),
  name: z.string().nullish(),
  cwd_basename: z.string().nullish(),
  state: z.string(),
  code: z.string(),
  category: z.string(),
  overlays: z.array(z.string()),
  terminal: z.boolean(),
  detected_at: z.number().finite(),
  reset_at: z.number().finite().nullable(),
  next_retry_at: z.number().finite().nullable(),
  cancel_requested: z.boolean(),
  thread_enabled: z.boolean(),
  hold: z.unknown(),
  not_before: z.number().finite().nullable(),
  postponed_until: z.number().finite().nullable(),
});

const rawStatus = z.object({
  ok: z.literal(true),
  status: z.object({
    enabled: z.boolean(),
    observe_only: z.boolean(),
    watcher_running: z.boolean(),
    watcher: z.object({ ticking: z.boolean() }),
    settings: z.object({ recover_usage_limit: z.boolean() }),
  }),
  pending: z.array(rawPending),
});

type RecoveryState = Pick<CodexRecoveryData,
  'checkedAt' | 'enabled' | 'observeOnly' | 'watcherRunning' | 'watcherTicking' | 'recoverUsageLimit' | 'pending'>;

/** Only safe, selected plugin state leaves the bridge. No prompts, logs, paths or raw settings. */
export function parseRecoveryStatus(value: unknown, now = new Date()): RecoveryState {
  const { status, pending } = rawStatus.parse(value);
  const automated = status.enabled && !status.observe_only && status.watcher_running &&
    status.watcher.ticking && status.settings.recover_usage_limit;
  return {
    checkedAt: now.toISOString(),
    enabled: status.enabled,
    observeOnly: status.observe_only,
    watcherRunning: status.watcher_running,
    watcherTicking: status.watcher.ticking,
    recoverUsageLimit: status.settings.recover_usage_limit,
    pending: pending.filter((row) => !row.terminal).map((row): RecoveryPending => ({
      interruptionId: row.interruption_id,
      threadId: row.thread_id,
      name: row.name || row.cwd_basename || null,
      state: row.code,
      overlays: row.overlays,
      detectedAt: row.detected_at,
      resetAt: row.reset_at,
      nextRetryAt: row.next_retry_at,
      canCancel: !row.cancel_requested,
      canRetry: automated && row.category === 'usage_limit' && row.state === 'waiting_reset' &&
        row.code === 'waiting_reset' && row.thread_enabled && !row.cancel_requested &&
        row.overlays.length === 0 && row.hold === null && row.not_before === null && row.postponed_until === null,
    })),
  };
}

/** A fixed expression plus allowlisted verb and identifier only. The Pi's local 'pc' command
 * uses the owner's already-authenticated SSH bridge to Windows. Never route this through the
 * other dashboards' restricted SSH key or expose a generic command path. */
export function recoveryBridgeCommand(action: 'status' | RecoveryAction, id?: string): string[] {
  if (action !== 'status' && !recoveryActionSchema.safeParse(action).success) throw new Error('invalid-recovery-action');
  if (action === 'cancel' || action === 'retry') {
    if (!id || !RECOVERY_ID.test(id)) throw new Error('invalid-interruption');
  } else if (id !== undefined) throw new Error('invalid-interruption');
  const script = "& (Join-Path $env:USERPROFILE 'GitHub\\Personal-Dashboard\\scripts\\pc-control\\codex-recovery-desktop.ps1')";
  return ['exec', '--', `${script} -Action ${action}${id ? ` -InterruptionId '${id}'` : ''}`];
}

export interface RecoveryBridge {
  status(force?: boolean): Promise<RecoveryState>;
  control(action: RecoveryAction, id?: string): Promise<void>;
}

export function createRecoveryBridge(run: PcRunner, now = Date.now): RecoveryBridge {
  // UI and monitor share passive reads. A confirmed action invalidates that observation.
  let cached: { state: RecoveryState; at: number } | undefined;
  let tail: Promise<unknown> = Promise.resolve();
  function serial<T>(work: () => Promise<T>): Promise<T> {
    const result = tail.then(work);
    tail = result.catch(() => undefined);
    return result;
  }
  async function invoke(action: 'status' | RecoveryAction, id?: string) {
    const result = await run(recoveryBridgeCommand(action, id));
    const json = z.object({ ok: z.boolean() }).passthrough().parse(lastJsonLine(result.stdout));
    if (result.code !== 0 || !json.ok) throw new Error('recovery-unavailable');
    return json;
  }
  return {
    status: (force = false) => serial(async () => {
      if (!force && cached && now() - cached.at < 30_000) return cached.state;
      const at = now();
      cached = undefined;
      const state = parseRecoveryStatus(await invoke('status'), new Date(at));
      cached = { at, state };
      return state;
    }),
    control: (action, id) => serial(async () => {
      // The desktop script checks the current exact row again before changing it.
      cached = undefined;
      await invoke(action, id);
    }),
  };
}

type Live = RecoveryLiveAccount & { fingerprint: string; blocked: boolean; allowed: boolean };
/** Do not use the dashboard's quota cache here: it deliberately rolls old windows forward for
 * display. Only a fresh account RPC with both known enforced windows and the actual allowance
 * flag can authorize an early check. */
export function confirmedLiveAccount(
  observation: CodexAccountObservation, now = Date.now(),
): Live | undefined {
  const { fiveHour, weekly, ordinaryUsageAllowed, asOf } = observation;
  if (!observation.available || !fiveHour || !weekly || typeof ordinaryUsageAllowed !== 'boolean' || !asOf ||
    observation.fiveHourStatus !== 'limited' || observation.weeklyStatus !== 'limited' ||
    !Number.isFinite(Date.parse(asOf)) || Math.abs(now - Date.parse(asOf)) > 60_000 ||
    !Number.isFinite(Date.parse(fiveHour.resetsAt)) || !Number.isFinite(Date.parse(weekly.resetsAt))) return undefined;
  return {
    checkedAt: asOf,
    fiveHourUsedPercent: fiveHour.usedPercent,
    weeklyUsedPercent: weekly.usedPercent,
    ordinaryUsageAllowed,
    fingerprint: `${fiveHour.resetsAt}|${weekly.resetsAt}`,
    blocked: !ordinaryUsageAllowed && (fiveHour.usedPercent >= 100 || weekly.usedPercent >= 100),
    allowed: ordinaryUsageAllowed && fiveHour.usedPercent < 100 && weekly.usedPercent < 100,
  };
}

type Blocked = { reading: Live; interruptionIds: Set<string> };
/** Only the same exact previously-waiting interruptions, still eligible, before their old
 * scheduled reset. The watcher itself revalidates the conversation and will refuse stale work.
 * If the binding/identity is uncertain, nothing gets queued here. */
export function earlyRecheckCandidates(
  before: Blocked | undefined, after: Live, pending: RecoveryPending[], now = Date.now(),
): RecoveryPending[] {
  if (!before || !before.reading.blocked || !after.allowed ||
    now - Date.parse(before.reading.checkedAt) > 2 * 60_000) return [];
  const dropped = (before.reading.fiveHourUsedPercent >= 100 && after.fiveHourUsedPercent < 100) ||
    (before.reading.weeklyUsedPercent >= 100 && after.weeklyUsedPercent < 100);
  if (!dropped) return [];
  return pending.filter((row) => row.canRetry && before.interruptionIds.has(row.interruptionId) &&
    row.resetAt !== null && row.resetAt * 1000 > now);
}

export class RecoveryMonitor {
  private before: Blocked | undefined;
  private live: Live | undefined;
  private last: CodexRecoveryData['lastEarlyRecheck'] = null;
  private requested = new Set<string>();
  private attempted = new Set<string>();
  private loaded = false;
  private busy = false;

  constructor(
    private readonly bridge: RecoveryBridge,
    readonly enabled: boolean,
    private readonly journalPath: string,
    private readonly account = codexAccountSnapshot,
    private readonly now = () => Date.now(),
  ) {}

  private async load() {
    if (this.loaded) return;
    this.loaded = true;
    try {
      const value = z.array(z.string()).parse(JSON.parse(await readFile(this.journalPath, 'utf8')));
      this.requested = new Set(value.slice(-256));
    } catch { /* Missing/corrupt journal is not evidence of a new reset. */ }
  }

  private async record(key: string) {
    this.requested.add(key);
    try {
      await mkdir(dirname(this.journalPath), { recursive: true });
      const temp = this.journalPath + '.tmp';
      await writeFile(temp, JSON.stringify([...this.requested].slice(-256)), { mode: 0o600 });
      await rename(temp, this.journalPath);
    } catch { console.warn('[codex-recovery] could not persist recheck journal'); }
  }

  async tick() {
    if (!this.enabled || this.busy) return;
    this.busy = true;
    try {
      await this.load();
      const status = await this.bridge.status();
      const eligible = status.pending.filter((row) => row.canRetry);
      if (!eligible.length) { this.before = undefined; this.live = undefined; return; }
      const reading = confirmedLiveAccount(await this.account(), this.now());
      if (!reading) { this.live = undefined; return; }
      this.live = reading;
      if (reading.blocked) {
        this.before = { reading, interruptionIds: new Set(eligible.map((row) => row.interruptionId)) };
        return;
      }
      if (!reading.allowed) { this.before = undefined; return; }
      const rows = earlyRecheckCandidates(this.before, reading, eligible, this.now());
      this.before = undefined;
      let count = 0;
      for (const row of rows) {
        const key = `${reading.fingerprint}|${row.interruptionId}`;
        if (this.requested.has(key) || this.attempted.has(key)) continue;
        // An ambiguous/failed request is not repeated in this process. Never directly
        // send a continuation; retry_now only brings forward the watcher's next check.
        this.attempted.add(key);
        try {
          await this.bridge.control('retry', row.interruptionId);
          await this.record(key);
          count++;
        } catch { console.warn('[codex-recovery] early check request not confirmed'); }
      }
      if (count) this.last = { at: new Date(this.now()).toISOString(), count };
    } catch {
      // Desktop offline or bridge unavailable: never wake it or infer a reset.
      this.before = undefined;
      this.live = undefined;
    } finally { this.busy = false; }
  }

  async view(force = false): Promise<CodexRecoveryData> {
    const status = await this.bridge.status(force);
    const liveAccount = this.live ? {
      checkedAt: this.live.checkedAt,
      fiveHourUsedPercent: this.live.fiveHourUsedPercent,
      weeklyUsedPercent: this.live.weeklyUsedPercent,
      ordinaryUsageAllowed: this.live.ordinaryUsageAllowed,
    } : null;
    return codexRecoveryDataSchema.parse({
      ...status,
      earlyRecheckEnabled: this.enabled,
      liveAccount,
      lastEarlyRecheck: this.last,
    });
  }
}

type RecoveryAccess = { ownerLogin: string; serveHost: string };
const localhost = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
/** Tailscale Serve strips incoming identity headers and adds its verified user login.
 * Trust it only when the backend is bound to loopback and the configured private Serve host
 * matches; no anonymous/local HTTP bypass. The internal monitor does not call HTTP. */
export function isRecoveryOwner(req: Request, access: RecoveryAccess): boolean {
  const host = req.get('host')?.toLowerCase();
  const allowedHosts = [access.serveHost.toLowerCase(), access.serveHost.toLowerCase() + ':443',
    access.serveHost.toLowerCase() + ':8443'];
  return localhost.has(req.socket.remoteAddress ?? '') && allowedHosts.includes(host ?? '') &&
    req.get('Tailscale-User-Login') === access.ownerLogin;
}

export function createCodexRecoveryRouter(
  bridge: RecoveryBridge, monitor: RecoveryMonitor, access: RecoveryAccess,
) {
  const router = Router();
  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (!isRecoveryOwner(req, access)) return res.status(403).json({ error: 'recovery-forbidden' });
    next();
  });
  router.get('/', async (req, res) => {
    try { res.json(await monitor.view(req.query.fresh === '1')); }
    catch { res.status(503).json({ error: 'recovery-unavailable' }); }
  });
  router.post('/:action', async (req, res) => {
    const action = recoveryActionSchema.safeParse(req.params.action);
    const body = z.object({ confirm: recoveryActionSchema, interruptionId: z.string().regex(RECOVERY_ID).optional() })
      .strict().safeParse(req.body);
    if (!action.success || !body.success || body.data.confirm !== action.data ||
      (['cancel', 'retry'].includes(action.data) !== Boolean(body.data.interruptionId))) {
      return res.status(400).json({ error: 'invalid-recovery-action' });
    }
    try {
      const id = body.data.interruptionId;
      if (id) {
        const status = await bridge.status(true);
        const row = status.pending.find((item) => item.interruptionId === id);
        if (!row || !(action.data === 'cancel' ? row.canCancel : row.canRetry)) {
          return res.status(409).json({ error: 'recovery-not-eligible' });
        }
      }
      await bridge.control(action.data, id);
      res.json(await monitor.view());
    } catch { res.status(503).json({ error: 'recovery-unavailable' }); }
  });
  return router;
}
