import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { z } from 'zod';
import { PC_ACTIONS, PC_AGENT_ACTIONS, PC_AGENTS, type HueData } from '@personal-dashboard/shared';
import { createExecRunner, PcActionError } from './providers/pcControl.js';
import { createDeskRouter } from './deskControl.js';
import { createCodexRecoveryRouter, createRecoveryBridge, RecoveryMonitor } from './codexRecovery.js';
import { createClaudeAutoContinueRouter } from './claudeAutoContinue.js';
import { createPalworldRouter, createWindowsPalworldRunner } from './palworldHost.js';
import { parseHealthIngestBody } from './healthIngest.js';
import {
  EXTERNALLY_WRITTEN_PROVIDER_IDS,
  listenForProviderRefresh,
  notifyProviderRefresh,
} from './refreshNotify.js';
import { createWidgetEventStream } from './widgetEvents.js';
import { createWorkspaceAppProxy, createWorkspacesRouter } from './workspaces.js';
import { persistProviderHistory } from './providerHistory.js';
import { loadConfig } from './config.js';
import { loadEnv } from './env.js';
import { createDatabase } from './db/client.js';
import { migrateDatabase } from './db/migrate.js';
import { LayoutStore } from './layoutStore.js';
import { ProviderScheduler } from './scheduler.js';
import { createProviders } from './providers/index.js';
import { HUE_SYNC_PROVIDER_ID } from './providers/hueSync.js';
import { createCommandCenterProvider } from './providers/commandCenter.js';
import { SignalHistoryStore } from './signalHistory.js';
import { createIssue, issueErrorCode, parseIssueInput } from './issues.js';
import { availableProjects, codeActionError, launchCodeAction } from './codeSession.js';
import { createOwnedReposCache, listOwnedRepos } from './providers/github.js';
import { todayInZone } from './providers/health.js';
import { createRemyProgressRouter, parseRemyAccess, RemyProgressCache } from './remyProgress.js';

// A transient network blip (e.g. a Postgres socket erroring outside any awaited query, as seen
// with Railway's TCP proxy) otherwise crashes the whole process — Node treats an unhandled
// rejection as fatal by default. launchd's KeepAlive then restarts it in a tight loop, wiping every
// provider's in-memory state each time, which is why polling-cadence data (like the Claude usage
// widget's PTY probe) can look frozen for hours even though nothing in the providers themselves
// is broken. Log and keep running instead, matching this codebase's provider-level resilience.
process.on('unhandledRejection', (reason) => {
  console.error('[server] unhandled rejection:', reason);
});
process.on('uncaughtException', (error) => {
  console.error('[server] uncaught exception:', error);
});

const env = loadEnv();
const config = loadConfig();
const database = createDatabase(env.databaseUrl);
// Not awaited: if Postgres is unreachable (Railway stopped, usage cap) or another install holds the
// migration lock, awaiting here kept the server from ever binding its port and took the whole
// dashboard down with it. Providers already tolerate a failing database; the listener must not wait.
void migrateDatabase(database).catch((error) => console.error('[db] migration did not complete:', error));
const app = express();
app.disable('x-powered-by');
const workspaces = ['127.0.0.1', 'localhost', '::1'].includes(env.host) ? config.workspaces : undefined;
if (workspaces) app.use(createWorkspaceAppProxy(workspaces));
app.use(express.json());
if (workspaces) app.use('/api/workspaces', createWorkspacesRouter(workspaces));

const scheduler = new ProviderScheduler();
const providers = createProviders(env, config, database, () => scheduler.getEnvelope('clash-royale')?.data);
for (const provider of providers.all) {
  scheduler.register(provider);
}
const signalHistory = new SignalHistoryStore(database);
scheduler.register(createCommandCenterProvider(scheduler, signalHistory, config));
// Archive every provider's payload as it settles. Unchanged readings are skipped, so the archive
// grows with the data rather than with the poll rate.
// The music sync's state is per machine and says nothing worth keeping, so it is never archived.
persistProviderHistory(scheduler, signalHistory, [
  ...config.history.excludeProviders, HUE_SYNC_PROVIDER_ID, ...config.widgetMirror.flatMap((source) => source.providers),
]);
// Bound that growth. Runs on every dashboard rather than an elected one: the delete is idempotent
// and cheap, and electing a leader would mean nothing prunes while that machine is asleep.
if (config.history.retentionDays > 0) {
  const prune = () => {
    void signalHistory
      .prune(config.history.retentionDays)
      .then((rows) => {
        if (rows > 0) console.log(`[history] pruned ${rows} observations older than ${config.history.retentionDays}d`);
      })
      .catch((error) => console.error('[history] could not prune:', error));
  };
  prune();
  setInterval(prune, config.history.pruneIntervalMs).unref();
}
// Recompute the ranking as soon as any source settles, not just on command-center's own timer —
// otherwise a cold start can snapshot an all-fallback ranking and sit on it for a full cycle.
// Throttled: with ~15 providers settling independently (some every few seconds), triggering the
// DB-heavy command-center fetch on every single settle saturates the Postgres pool and starves
// command-center's own 5s budget — see the timeout incident this was written to fix.
const COMMAND_CENTER_SETTLE_THROTTLE_MS = 10_000;
let commandCenterSettleTimer: NodeJS.Timeout | undefined;
scheduler.onSettled((id) => {
  if (id === 'command-center' || commandCenterSettleTimer) return;
  commandCenterSettleTimer = setTimeout(() => {
    commandCenterSettleTimer = undefined;
    void scheduler.refresh('command-center');
  }, COMMAND_CENTER_SETTLE_THROTTLE_MS);
  commandCenterSettleTimer.unref?.();
});
scheduler.start();
// The sync pushes its own changes (track, palette, rooms) instead of waiting out a poll. Coalesced,
// because one track change fires several updates in the same tick.
let hueSyncRefreshQueued = false;
providers.hueSync.onChange(() => {
  if (hueSyncRefreshQueued) return;
  hueSyncRefreshQueued = true;
  setTimeout(() => {
    hueSyncRefreshQueued = false;
    void scheduler.refresh(HUE_SYNC_PROVIDER_ID);
  }, 50).unref?.();
});
if (providers.hueSync.isConfigured()) providers.hueSync.resume();
const layoutStore = new LayoutStore(
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../.data/layout.json'),
);
const ownedReposCache = createOwnedReposCache();

const AI_USAGE_WIDGET_IDS = new Set(['ai-usage-claude', 'ai-usage-codex']);

app.get('/api/health', (_req, res) => {
  res.json({ ok: true });
});

// Owner-only, lazy private project metadata. Never archive or forward it with
// ordinary widget history, mirror endpoints or the public status-site feed.
const remyAccess = parseRemyAccess(env);
app.use('/api/remy', createRemyProgressRouter(remyAccess, remyAccess && env.pcControl?.kind === 'local'
  ? new RemyProgressCache(createExecRunner(env.pcControl), fileURLToPath(new URL('../.data/remy-progress.json', import.meta.url)))
  : undefined));

// Pushes "widget X settled" to open dashboards so they read it now instead of on their next poll.
const widgetEvents = createWidgetEventStream();
app.get('/api/events', widgetEvents.handler);
scheduler.onSettled((id) => widgetEvents.broadcast(id));

const locationSchema = z.object({
  lat: z.number().min(-90).max(90),
  lon: z.number().min(-180).max(180),
});

app.post('/api/weather/location', async (req, res) => {
  const parsed = locationSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid-location' });
    return;
  }
  providers.weather.setCoords(parsed.data);
  providers.transit.setCoords(parsed.data);
  providers.power.setCoords(parsed.data);
  await scheduler.refresh('weather'); // refresh() never throws — it stores the failure on the entry
  await scheduler.refresh('transit');
  await scheduler.refresh('power');
  res.json({ ok: true });
});

const hueStateSchema = z
  .object({
    on: z.boolean().optional(),
    brightness: z.number().min(1).max(100).optional(),
  })
  .refine((body) => body.on !== undefined || body.brightness !== undefined, {
    message: 'at least one of on/brightness is required',
  });

app.post('/api/hue/lights/:id', async (req, res) => {
  const parsed = hueStateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid-hue-state' });
    return;
  }
  try {
    await providers.hue.setLightState(req.params.id, parsed.data);
  } catch {
    res.status(502).json({ error: 'hue-control-failed' });
    return;
  }
  await scheduler.refresh('hue', true);
  res.json(scheduler.getEnvelope('hue'));
});

const hueGroupSchema = z.object({ on: z.boolean() });

app.post('/api/hue/groups/:id', async (req, res) => {
  const parsed = hueGroupSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid-hue-state' });
    return;
  }
  try {
    await providers.hue.setGroupState(req.params.id, parsed.data.on);
    // Switching a synced room off means "I'm done with these lights", not "restore them later".
    if (!parsed.data.on) providers.hueSync.release(req.params.id);
  } catch {
    res.status(502).json({ error: 'hue-control-failed' });
    return;
  }
  await scheduler.refresh('hue', true);
  res.json(scheduler.getEnvelope('hue'));
});

app.post('/api/hue/scenes/:id', async (req, res) => {
  try {
    await providers.hue.activateScene(req.params.id);
  } catch {
    res.status(502).json({ error: 'hue-control-failed' });
    return;
  }
  // A scene is the user taking the room back from the music sync. Resolved from the cached
  // widget data, so it costs no extra cloud request.
  const hueData = scheduler.getEnvelope('hue')?.data as HueData | undefined;
  const sceneRoom = hueData?.scenes.find((scene) => scene.id === req.params.id)?.room;
  const sceneRoomId = hueData?.rooms.find((room) => room.name === sceneRoom)?.id;
  if (sceneRoomId) providers.hueSync.release(sceneRoomId);
  await scheduler.refresh('hue', true);
  res.json(scheduler.getEnvelope('hue'));
});

app.post('/api/hue/sync/:roomId', async (req, res) => {
  const parsed = hueGroupSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid-hue-sync' });
    return;
  }
  if (!providers.hueSync.isConfigured()) {
    res.status(503).json({ error: 'hue-sync-not-configured' });
    return;
  }
  try {
    await providers.hueSync.setRoom(req.params.roomId, parsed.data.on);
  } catch (error) {
    console.error(`[hue-sync] could not ${parsed.data.on ? 'start' : 'stop'} room (${error instanceof Error ? error.message : 'unknown'})`);
    res.status(502).json({ error: 'hue-control-failed' });
    return;
  }
  await scheduler.refresh(HUE_SYNC_PROVIDER_ID);
  res.json(scheduler.getEnvelope(HUE_SYNC_PROVIDER_ID));
});

// The body must be JSON naming the action again. Besides catching a wrong button, that keeps
// other web pages out: a cross-site request can only send JSON after a CORS preflight, which this
// server never approves, while an empty or form POST needs none and could otherwise shut the PC down.
const pcActionSchema = z.object({ confirm: z.enum(PC_ACTIONS) });

app.use('/api/desk', createDeskRouter(env.pcControl ? createExecRunner(env.pcControl) : undefined));
if (env.codexRecovery && env.pcControl?.kind === 'local') {
  const bridge = createRecoveryBridge(createExecRunner(env.pcControl));
  const monitor = new RecoveryMonitor(
    bridge, env.codexRecovery.earlyRecheck,
    fileURLToPath(new URL('../.data/codex-recovery-rechecks.json', import.meta.url)),
  );
  app.use('/api/codex-recovery', createCodexRecoveryRouter(bridge, monitor, env.codexRecovery));
  app.use('/api/claude-auto-continue', createClaudeAutoContinueRouter(createExecRunner(env.pcControl), env.codexRecovery));
  if (monitor.enabled) {
    // Read real live account allowance every 30s only while eligible PC
    // recoveries exist. Never launch a Codex model request or wake the PC.
    void monitor.tick();
    setInterval(() => void monitor.tick(), 30_000).unref();
  }
}
const palworldWindowsScript = process.platform === 'win32'
  ? env.palworldControlScript ?? fileURLToPath(new URL('../../scripts/palworld-control/windows-host.ps1', import.meta.url))
  : undefined;
app.use('/api/palworld', createPalworldRouter(
  env.palworldControl
    ? createExecRunner(env.palworldControl)
    : palworldWindowsScript ? createWindowsPalworldRunner(palworldWindowsScript) : undefined,
  new URL('../.data/palworld-worlds.json', import.meta.url),
));

app.post('/api/pc/:action', async (req, res) => {
  const action = z.enum(PC_ACTIONS).safeParse(req.params.action);
  const body = pcActionSchema.safeParse(req.body);
  if (!action.success || !body.success || body.data.confirm !== action.data) {
    res.status(400).json({ error: 'invalid-pc-action' });
    return;
  }
  try {
    await providers.pcControl.act(action.data);
  } catch (error) {
    const code = error instanceof PcActionError ? error.code : 'action-failed';
    console.error(`[pc-control] ${action.data} failed (${code})`);
    res.status(code === 'unreachable' ? 409 : code === 'pc-control-unavailable' ? 503 : 502).json({ error: code });
    return;
  }
  await scheduler.refresh('pc-control', true);
  res.json(scheduler.getEnvelope('pc-control'));
});

// Claude Code / Codex remote control on the PC (the Pi wakes it first if needed). Same JSON-body
// rule as the power actions. `folder` is null for the repos root, otherwise (Claude only) one of
// config.json's `pcControl.claudeFolders`; the provider refuses anything else.
const pcAgentSchema = z.object({
  confirm: z.enum(PC_AGENT_ACTIONS),
  agent: z.enum(PC_AGENTS),
  folder: z.string().nullable().default(null),
});

app.post('/api/pc/agent/:action', async (req, res) => {
  const action = z.enum(PC_AGENT_ACTIONS).safeParse(req.params.action);
  const body = pcAgentSchema.safeParse(req.body);
  if (!action.success || !body.success || body.data.confirm !== action.data) {
    res.status(400).json({ error: 'invalid-pc-action' });
    return;
  }
  const { agent, folder } = body.data;
  try {
    await providers.pcControl.agent(action.data, agent, folder);
  } catch (error) {
    const code = error instanceof PcActionError ? error.code : 'action-failed';
    console.error(`[pc-control] ${agent} ${action.data} failed (${code})`);
    const status = code === 'invalid-folder' ? 400 : code === 'pc-control-unavailable' ? 503 : 502;
    res.status(status).json({ error: code });
    return;
  }
  await scheduler.refresh('pc-control', true);
  res.json(scheduler.getEnvelope('pc-control'));
});

// Ingest endpoint for an Apple Health Shortcut running on the user's phone (over Tailscale).
// Same trust model as the rest of the dashboard: loopback + `tailscale serve`, no separate auth.
// Accepts either a single day sample or `{ days: [...] }` covering a multi-day window.
app.post('/api/health/ingest', async (req, res) => {
  const samples = parseHealthIngestBody(req.body);
  if (!samples) {
    res.status(400).json({ error: 'invalid-health-sample' });
    return;
  }
  const today = todayInZone(env.timezone);
  // Preserve submission order when several samples update the same date.
  await samples.reduce<Promise<unknown>>(
    (previous, sample) => previous.then(() => providers.health.ingest(sample, today)),
    Promise.resolve(),
  );
  await scheduler.refresh('health'); // reflect the new samples immediately, not on the next 5-min poll
  await scheduler.refresh('command-center');
  // This dashboard is already up to date; the announcement is for the other installations, which
  // only learn about a write through the database they share.
  await notifyProviderRefresh(database, 'health');
  res.json({ ok: true });
});

const layoutOrderSchema = z.object({
  order: z.array(z.string().min(1)).refine((order) => new Set(order).size === order.length, {
    message: 'order must not contain duplicates',
  }),
});

app.get('/api/layout', (_req, res) => {
  res.json({ layout: layoutStore.getAll() });
});

app.put('/api/layout/:sectionId', (req, res) => {
  const parsed = layoutOrderSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid-layout-order' });
    return;
  }
  layoutStore.set(req.params.sectionId, parsed.data.order);
  res.json({ order: parsed.data.order });
});

app.get('/api/widgets', (_req, res) => {
  res.json({ widgets: scheduler.list() });
});

app.get('/api/widgets/:id', (req, res) => {
  const envelope = scheduler.getEnvelope(req.params.id);
  if (!envelope) {
    res.status(404).json({ error: 'unknown-widget' });
    return;
  }
  res.json(envelope);
});

app.get('/api/github/repos', async (_req, res) => {
  if (!env.github) {
    res.status(503).json({ error: 'github-not-configured' });
    return;
  }
  try {
    const { repos, stale } = await ownedReposCache(env.github);
    if (stale) console.warn('[github/repos] serving cached repositories after upstream failure');
    res.json({ repos });
  } catch (error) {
    // Never log the raw error here — it can carry the auth token in its request URL/headers.
    const status = typeof error === 'object' && error !== null && 'status' in error ? (error as { status?: unknown }).status : undefined;
    const statusLabel = typeof status === 'number' || typeof status === 'string' ? String(status) : 'unknown';
    console.error(`[github/repos] failed (status ${statusLabel})`);
    res.status(502).json({ error: 'github-repos-failed' });
  }
});

app.post('/api/github/issues', async (req, res) => {
  if (!env.githubIssuesToken || !env.github) {
    res.status(503).json({ error: 'github-issues-not-configured' });
    return;
  }
  try {
    const allowedRepos = await listOwnedRepos(env.github);
    const issue = parseIssueInput(req.body, allowedRepos);
    res.status(201).json(await createIssue(env.githubIssuesToken, issue));
  } catch (error) {
    const code = issueErrorCode(error);
    if (code === 'github-write-failed') console.error(`[github/issues] failed (${code})`);
    res.status(code === 'invalid-issue' || code === 'repo-not-allowed' ? 400 : 502).json({ error: code });
  }
});

app.get('/api/code/projects', (_req, res) => res.json({ projects: availableProjects(config) }));

app.post('/api/code/actions', async (req, res) => {
  try {
    await launchCodeAction(req.body, config);
    res.status(204).end();
  } catch (error) {
    const code = codeActionError(error);
    res.status(code === 'invalid-code-action' || code === 'project-not-configured' ? 400 : 502).json({ error: code });
  }
});

app.post('/api/widgets/:id/refresh', async (req, res) => {
  if (!AI_USAGE_WIDGET_IDS.has(req.params.id)) {
    res.status(404).json({ error: 'refresh-not-supported' });
    return;
  }

  await scheduler.refresh(req.params.id, true);
  const envelope = scheduler.getEnvelope(req.params.id);
  if (!envelope) {
    res.status(404).json({ error: 'unknown-widget' });
    return;
  }
  res.json(envelope);
});

if (env.isProduction) {
  const dirname = path.dirname(fileURLToPath(import.meta.url));
  const clientDist = path.resolve(dirname, '../../client/dist');
  app.use(express.static(clientDist));
  app.get(/^\/(?!api\/).*/, (_req, res) => {
    res.sendFile(path.join(clientDist, 'index.html'));
  });
}

// A Shortcut posting to the always-on ingest service, or a GitHub webhook reaching it, writes to
// the shared database without this process noticing until that provider's next poll.
void listenForProviderRefresh(database, (providerId) => {
  // No id means "you reconnected and may have missed an announcement". Refreshing everything would
  // kick off expensive probes (the Claude PTY one alone can take 35s), so refresh only the
  // providers an outside writer can actually change.
  for (const id of providerId ? [providerId] : EXTERNALLY_WRITTEN_PROVIDER_IDS) {
    void scheduler.refresh(id);
  }
  void scheduler.refresh('command-center');
}).catch((error) => {
  console.error('[refresh] announcements unavailable, falling back to polling:', error);
});

const server = app.listen(env.port, env.host, () => {
  console.log(`Dashboard server on http://${env.host}:${env.port} (${env.timezone})`);
});

server.on('error', (err: NodeJS.ErrnoException) => {
  if (err.code === 'EADDRINUSE') {
    console.error(
      `Port ${env.port} is already in use — a stale server process is likely still running. ` +
        `Run \`lsof -ti tcp:${env.port} | xargs kill\` and restart.`,
    );
  } else {
    console.error(err);
  }
  process.exit(1);
});

async function closeDatabase(): Promise<void> {
  scheduler.stop();
  await database.client.end({ timeout: 5 });
}

process.once('SIGINT', () => void closeDatabase().finally(() => process.exit(0)));
process.once('SIGTERM', () => void closeDatabase().finally(() => process.exit(0)));
