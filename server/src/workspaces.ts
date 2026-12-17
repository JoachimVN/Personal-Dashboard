import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import path from 'node:path';
import { Router, type RequestHandler } from 'express';
import {
  workspaceDesktopSchema, workspaceProjectSchema, workspaceRunRequestSchema,
  workspaceRunSchema, workspaceSnapshotSchema, type WorkspaceBoard, type WorkspaceRun,
} from '@personal-dashboard/shared';
import { z } from 'zod';

const localPath = z.string().min(1).refine(path.isAbsolute, 'Expected an absolute local path.');
const target = z.object({
  id: workspaceRunRequestSchema.shape.target,
  executable: localPath,
  args: z.array(z.string().max(2_048)).max(30),
  cwd: localPath,
});
const project = workspaceProjectSchema.extend({
  snapshotFile: localPath.optional(),
  targets: z.array(target).max(2).default([]),
  proxy: z.object({
    host: z.string().regex(/^[a-z0-9.-]+:\d{2,5}$/),
    port: z.number().int().min(1024).max(65535),
    paths: z.array(z.string().startsWith('/')).min(1),
    prefixes: z.array(z.string().startsWith('/').endsWith('/')).default([]),
    entry: z.string().startsWith('/').optional(),
  }).optional(),
});

export const workspacesConfigSchema = z.object({
  projects: z.array(project).min(1).max(8),
  desktopFile: localPath.optional(),
  desktopTimeoutSeconds: z.number().int().min(15).max(600).default(90),
  runFile: localPath,
}).superRefine(({ projects }, ctx) => {
  if (new Set(projects.map(({ id }) => id)).size !== projects.length) {
    ctx.addIssue({ code: 'custom', path: ['projects'], message: 'Workspace project IDs must be unique.' });
  }
  projects.forEach(({ targets }, index) => {
    if (new Set(targets.map(({ id }) => id)).size !== targets.length) {
      ctx.addIssue({ code: 'custom', path: ['projects', index, 'targets'], message: 'A machine may be listed once per project.' });
    }
  });
});

type Config = z.infer<typeof workspacesConfigSchema>;

/** Configured paths on a private app origin. The dashboard and other API paths stay on Express. */
export function createWorkspaceAppProxy(config: Config): RequestHandler {
  const proxies = config.projects.flatMap(({ proxy }) => proxy ? [proxy] : []);
  return (req, res, next) => {
    const host = req.get('host')?.toLowerCase();
    const proxy = proxies.find((proxy) => proxy.host === host &&
      (proxy.paths.includes(req.path) || proxy.prefixes.some((prefix) => req.path.startsWith(prefix))));
    if (!proxy) return next();
    try {
      const decoded = decodeURIComponent(req.path);
      if (/[\\\x00]/.test(decoded) || decoded.split('/').some((part) => part === '.' || part === '..')) {
        res.sendStatus(400);
        return;
      }
    } catch {
      res.sendStatus(400);
      return;
    }
    if (!['GET', 'HEAD', 'POST'].includes(req.method)) {
      res.sendStatus(405);
      return;
    }

    const query = req.url.slice(req.path.length);
    const upstream = request({
      hostname: '127.0.0.1',
      port: proxy.port,
      method: req.method,
      path: (req.path === proxy.entry ? '/' : req.path) + query,
      headers: {
        host: proxy.host,
        ...Object.fromEntries(['origin', 'content-type', 'content-length', 'if-modified-since', 'if-none-match']
          .flatMap((key) => req.get(key) ? [[key, req.get(key)!]] : [])),
      },
    }, (response) => {
      res.status(response.statusCode ?? 502);
      for (const key of ['content-type', 'content-length', 'content-security-policy', 'cache-control',
        'x-content-type-options', 'location', 'last-modified', 'etag']) {
        const value = response.headers[key];
        if (typeof value === 'string') res.set(key, value);
      }
      response.on('error', () => res.destroy());
      response.pipe(res);
    });
    upstream.setTimeout(60_000, () => upstream.destroy());
    upstream.on('error', () => {
      if (res.headersSent) res.destroy();
      else res.status(502).set('Cache-Control', 'no-store').send('Game tools are restarting.');
    });
    res.on('close', () => upstream.destroy());
    req.pipe(upstream);
  };
}

function read<T>(file: string | undefined, schema: z.ZodType<T>): T | null {
  if (!file) return null;
  try {
    const result = schema.safeParse(JSON.parse(readFileSync(file, 'utf8')));
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}

function writeRuns(file: string, runs: WorkspaceRun[]): void {
  mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temp, JSON.stringify(runs), { mode: 0o600, flag: 'wx' });
    renameSync(temp, file);
  } finally {
    rmSync(temp, { force: true });
  }
}

export function createWorkspacesRouter(config: Config) {
  const router = Router();
  let runs = (read(config.runFile, z.array(workspaceRunSchema)) ?? []).map((run): WorkspaceRun => (
    run.status === 'running' ? { ...run, status: 'interrupted', finishedAt: new Date().toISOString() } : run
  ));

  function desktopState() {
    const heartbeat = read(config.desktopFile, workspaceDesktopSchema);
    const age = heartbeat ? Date.now() - Date.parse(heartbeat.observedAt) : Infinity;
    const online = age >= -15_000 && age < config.desktopTimeoutSeconds * 1_000;
    return { status: !config.desktopFile ? 'unknown' as const : online ? 'online' as const : 'offline' as const,
      active: online ? heartbeat?.active ?? [] : [] };
  }

  function persist(next: WorkspaceRun[]) {
    writeRuns(config.runFile, next);
    runs = next;
  }

  router.use((_req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    next();
  });

  router.get('/', (_req, res) => {
    const desktop = desktopState();
    const board: WorkspaceBoard = {
      desktop: desktop.status,
      projects: config.projects.map(({ id, title, home, icon, tools, snapshotFile, targets }) => {
        const snapshot = read(snapshotFile, workspaceSnapshotSchema);
        const active = desktop.active.includes(id);
        return {
          id, title, home, icon, tools, active, snapshot,
          available: Boolean(snapshot || tools.some(({ mode }) => mode === 'always')),
          targets: targets.map(({ id }) => ({ id, ready: id === 'pi' || desktop.status === 'online' })),
        };
      }),
      runs: runs.slice(0, 24),
    };
    res.json(board);
  });

  router.post('/runs', (req, res) => {
    if (req.get('x-workspace-action') !== 'simulation' || !req.is('application/json')) {
      res.status(403).json({ error: 'Request must come from the dashboard.' });
      return;
    }
    const parsed = workspaceRunRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Check the battle count and seed.' });
      return;
    }
    const input = parsed.data;
    const machine = config.projects.find(({ id }) => id === input.project)?.targets
      .find(({ id }) => id === input.target);
    if (!machine) {
      res.status(404).json({ error: 'That machine is unavailable for this project.' });
      return;
    }
    if (machine.id === 'windows' && desktopState().status !== 'online') {
      res.status(409).json({ error: 'The Windows PC is offline.' });
      return;
    }
    if (runs.some(({ target, status }) => target === machine.id && status === 'running')) {
      res.status(409).json({ error: 'This machine is already running a simulation.' });
      return;
    }

    const run: WorkspaceRun = { ...input, id: randomUUID(), status: 'running', startedAt: new Date().toISOString() };
    try {
      persist([run, ...runs].slice(0, 100));
    } catch {
      res.status(503).json({ error: 'The simulation history could not be saved.' });
      return;
    }
    const args = machine.args.map((arg) => arg.replaceAll('{battles}', String(input.battles))
      .replaceAll('{seed}', String(input.seed)).replaceAll('{runId}', run.id));
    const worker = spawn(machine.executable, args, { cwd: machine.cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    let startFailed = false;
    const collect = (chunk: string) => { output = (output + chunk).slice(-12_000); };
    worker.stdout.setEncoding('utf8').on('data', collect);
    worker.stderr.setEncoding('utf8').on('data', collect);
    worker.on('error', () => { startFailed = true; });
    worker.on('close', (code) => {
      const finished: WorkspaceRun = {
        ...run, status: code === 0 && !startFailed ? 'completed' : 'failed',
        finishedAt: new Date().toISOString(),
        output: startFailed ? 'The simulation runner could not start.' : output.trim(),
      };
      const next = runs.map((entry) => entry.id === run.id ? finished : entry);
      try {
        persist(next);
      } catch {
        runs = next;
        console.error('[workspaces] Could not save simulation results.');
      }
    });
    res.status(202).json(run);
  });

  return router;
}
