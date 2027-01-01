import { Router } from 'express';
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { palworldHostSchema, palworldWorldIdSchema, palworldWorldsSchema } from '@personal-dashboard/shared';
import { lastJsonLine, type PcRunner } from './providers/pcControl.js';

export function createWindowsPalworldRunner(script: string): PcRunner {
  return (args, signal) => new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, ...args], {
      signal, timeout: 25_000, windowsHide: true,
    }, (error, stdout) => {
      resolve({ stdout: String(stdout), code: error ? typeof error.code === 'number' ? error.code : null : 0 });
    });
  });
}

export function createPalworldRouter(run: PcRunner | undefined, catalogue?: string | URL) {
  const router = Router();
  let requesting = false;

  async function control(args: string[]) {
    if (!run) return null;
    try {
      const result = await run(args);
      if (result.code !== 0) return null;
      return palworldHostSchema.parse(lastJsonLine(result.stdout));
    } catch {
      return null;
    }
  }

  router.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });

  router.get('/', async (_req, res) => {
    const state = await control(['status']);
    if (state) return res.json({ ...state, canHost: state.canHost !== false });
    try {
      const worlds = catalogue ? palworldWorldsSchema.parse(JSON.parse(await readFile(catalogue, 'utf8'))) : [];
      res.json({ worlds, job: { phase: 'idle' }, canHost: false });
    } catch {
      // No controller and no saved worlds: this install has nothing to show, so the card hides itself.
      if (!run) return res.status(404).json({ error: 'palworld-not-configured' });
      res.status(503).json({ error: 'palworld-unavailable' });
    }
  });

  router.post('/host', async (req, res) => {
    const id = palworldWorldIdSchema.safeParse(req.body?.worldId);
    const inviteOnly = req.body?.confirm === 'invite';
    if (!id.success || (!inviteOnly && req.body?.confirm !== 'host')) {
      return res.status(400).json({ error: 'invalid-palworld-request' });
    }
    if (!run) return res.status(404).json({ error: 'palworld-not-configured' });
    if (requesting) return res.status(409).json({ error: 'palworld-host-pending' });
    requesting = true;
    try {
      const current = await control(['status']);
      if (!current) return res.status(503).json({ error: 'palworld-unavailable' });
      if (current.canHost === false) return res.status(404).json({ error: 'palworld-not-configured' });
      if (!inviteOnly && !current.worlds.some((world) => world.id === id.data)) {
        return res.status(404).json({ error: 'unknown-palworld-world' });
      }
      if (inviteOnly && (current.job.phase !== 'in-game' || current.job.worldId !== id.data)) {
        if (current.job.phase === 'ready' && current.job.worldId === id.data) return res.json({ ...current, canHost: true });
        return res.status(409).json({ error: 'palworld-session-inactive' });
      }
      const hostable = current.job.phase === 'idle' || current.job.phase === 'failed' || current.job.phase === 'game-open' ||
        // Hosting the world that is already open in-game only reads its invite code.
        (current.job.phase === 'in-game' && current.job.worldId === id.data);
      if (!hostable) {
        if ('worldId' in current.job && current.job.worldId === id.data) return res.json({ ...current, canHost: true });
        return res.status(409).json({ error: 'palworld-session-active' });
      }
      if (current.job.phase === 'failed' && current.job.canStop && current.job.worldId !== id.data) {
        return res.status(409).json({ error: 'palworld-session-active' });
      }
      const state = await control([current.job.phase === 'in-game' ? 'invite' : 'host', id.data]);
      if (!state) return res.status(503).json({ error: 'palworld-unavailable' });
      res.status(202).json({ ...state, canHost: true });
    } finally {
      requesting = false;
    }
  });

  router.post('/stop', async (req, res) => {
    const id = palworldWorldIdSchema.safeParse(req.body?.worldId);
    if (!id.success || req.body?.confirm !== 'stop') {
      return res.status(400).json({ error: 'invalid-palworld-request' });
    }
    if (!run) return res.status(404).json({ error: 'palworld-not-configured' });
    if (requesting) return res.status(409).json({ error: 'palworld-host-pending' });
    requesting = true;
    try {
      const current = await control(['status']);
      if (!current) return res.status(503).json({ error: 'palworld-unavailable' });
      if (current.canHost === false) return res.status(404).json({ error: 'palworld-not-configured' });
      const job = current.job;
      if (job.phase === 'stopping' && job.worldId === id.data) return res.json({ ...current, canHost: true });
      if ((job.phase !== 'ready' && job.phase !== 'failed') || !job.canStop || job.worldId !== id.data) {
        return res.status(409).json({ error: 'palworld-session-inactive' });
      }
      const state = await control(['stop', id.data]);
      if (!state) return res.status(503).json({ error: 'palworld-unavailable' });
      res.status(202).json({ ...state, canHost: true });
    } finally {
      requesting = false;
    }
  });

  return router;
}
