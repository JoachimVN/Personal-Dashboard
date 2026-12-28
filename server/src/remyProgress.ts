import { Router, type Request } from 'express';
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { remySnapshotSchema, type RemyData, type RemySnapshot } from '@personal-dashboard/shared';
import type { ServerEnv } from './env.js';
import { lastJsonLine, type PcRunner } from './providers/pcControl.js';

type Access = { ownerLogin: string; serveHost: string };
const loopback = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const maxBytes = 24 * 1024;
const pollMs = 60_000;

/** Same private Tailscale Serve boundary as Auto Resume. The desktop source
 * is explicitly not a generic public widget or the status-site push feed. */
export function parseRemyAccess(
  env: Pick<ServerEnv, 'host' | 'pcControl'>,
  settings: NodeJS.ProcessEnv = process.env,
  platform = process.platform,
): Access | undefined {
  const ownerLogin = settings.REMY_PROGRESS_OWNER_LOGIN?.trim() || settings.CODEX_RECOVERY_OWNER_LOGIN?.trim();
  const serveHost = settings.REMY_PROGRESS_SERVE_HOST?.trim() || settings.CODEX_RECOVERY_SERVE_HOST?.trim();
  if (settings.REMY_PROGRESS_ENABLED !== '1' || !ownerLogin || !serveHost ||
    !/^[a-z0-9.-]+\.ts\.net$/i.test(serveHost) || env.pcControl?.kind !== 'local' ||
    !['127.0.0.1', '::1'].includes(env.host) || platform !== 'linux') return undefined;
  return { ownerLogin, serveHost: serveHost.toLowerCase() };
}

/** Serve must be private and strip supplied identity headers. No local HTTP
 * bypass and no browser-provided identity, command, path, or query argument. */
export function isRemyOwner(req: Request, access: Access): boolean {
  const host = req.get('host')?.toLowerCase();
  return loopback.has(req.socket.remoteAddress ?? '') &&
    [access.serveHost, `${access.serveHost}:443`, `${access.serveHost}:8443`].includes(host ?? '') &&
    req.get('Tailscale-User-Login') === access.ownerLogin;
}

export function remyProgressCommand(): string[] {
  return ['exec', '--', "& (Join-Path $env:USERPROFILE 'GitHub\\Personal-Dashboard\\scripts\\pc-control\\remy-progress.ps1')"];
}

/** A lazy, single-flight cache. The only remote invocation is the same fixed,
 * read-only metadata script, on an owner-initiated GET at most once a minute.
 * `pc exec` never wakes the PC. No timer runs on the server. */
export class RemyProgressCache {
  private snapshot: RemySnapshot | null = null;
  private attemptedAt: string | null = null;
  private fresh = false;
  private initialized = false;
  private nextAttemptAt = 0;
  private failures = 0;
  private inFlight: Promise<RemyData> | null = null;

  constructor(private readonly run: PcRunner, private readonly cachePath: string,
    private readonly now = Date.now, private readonly timeoutMs = 7_000) {}

  private result(): RemyData {
    return {
      freshness: this.snapshot ? this.fresh ? 'fresh' : 'last-known' : 'unavailable',
      attemptedAt: this.attemptedAt,
      snapshot: this.snapshot,
    };
  }

  private async initialize() {
    if (this.initialized) return;
    this.initialized = true;
    try {
      if ((await stat(this.cachePath)).size > maxBytes) return;
      const saved = await readFile(this.cachePath, 'utf8');
      if (Buffer.byteLength(saved) <= maxBytes) this.snapshot = remySnapshotSchema.parse(JSON.parse(saved));
    } catch { /* Missing or invalid disk history is not a live reading. */ }
  }

  private async persist(snapshot: RemySnapshot) {
    try {
      const contents = JSON.stringify(snapshot);
      if (Buffer.byteLength(contents) > maxBytes) return;
      await mkdir(path.dirname(this.cachePath), { recursive: true, mode: 0o700 });
      const temporary = this.cachePath + '.tmp';
      await writeFile(temporary, contents, { mode: 0o600 });
      await rename(temporary, this.cachePath);
    } catch { /* In-memory last-good remains usable. Do not log source contents. */ }
  }

  private async read(): Promise<RemyData> {
    await this.initialize();
    if (this.now() < this.nextAttemptAt) return this.result();
    this.attemptedAt = new Date(this.now()).toISOString();
    const timeout = AbortSignal.timeout(this.timeoutMs);
    try {
      const response = await this.run(remyProgressCommand(), timeout);
      if (timeout.aborted || response.code !== 0 || Buffer.byteLength(response.stdout) > maxBytes) {
        throw new Error('unavailable');
      }
      const snapshot = remySnapshotSchema.parse(lastJsonLine(response.stdout));
      // Prevent a cached or invalid clock reading from appearing live.
      if (Math.abs(this.now() - Date.parse(snapshot.observedAt)) > 3 * pollMs ||
        (this.snapshot && Date.parse(snapshot.observedAt) < Date.parse(this.snapshot.observedAt))) {
        throw new Error('old-observation');
      }
      this.snapshot = snapshot;
      this.fresh = true;
      this.failures = 0;
      this.nextAttemptAt = this.now() + pollMs;
      await this.persist(snapshot);
    } catch {
      this.fresh = false;
      this.failures++;
      this.nextAttemptAt = this.now() + Math.min(5 * pollMs, pollMs * 2 ** Math.min(this.failures - 1, 3));
    }
    return this.result();
  }

  get(): Promise<RemyData> {
    if (!this.inFlight) this.inFlight = this.read().finally(() => { this.inFlight = null; });
    return this.inFlight;
  }
}

export function createRemyProgressRouter(access: Access | undefined, cache: RemyProgressCache | undefined) {
  const router = Router();
  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (!access || !cache) return res.status(404).json({ error: 'unavailable' });
    if (!isRemyOwner(req, access)) return res.status(403).json({ error: 'forbidden' });
    next();
  });
  // This cheap availability check is safe on the overview, including when
  // the desktop is asleep. It never checks the PC, and carries no user data.
  router.get('/available', (_req, res) => { res.json({ available: true }); });
  router.get('/', async (_req, res) => { res.json(await cache!.get()); });
  router.use((_req, res) => { res.status(404).json({ error: 'unavailable' }); });
  return router;
}
