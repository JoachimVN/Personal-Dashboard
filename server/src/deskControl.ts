import { Router } from 'express';
import { z } from 'zod';
import { deskActionSchema, deskToolSchema, type DeskSessions } from '@personal-dashboard/shared';
import { lastJsonLine, type PcRunner } from './providers/pcControl.js';

const agentResultSchema = z.object({ ok: z.literal(true) });
const agentStatusSchema = agentResultSchema.extend({
  sessions: z.array(z.object({ agent: z.string(), phase: z.string(), folder: z.string().nullish() })),
});

function deskState(phase: string): DeskSessions['codex'] {
  switch (phase) {
    case 'running': return 'open';
    case 'starting':
    case 'waking':
    case 'queued': return 'starting';
    case 'stopping': return 'stopping';
    case 'idle':
    case 'stopped': return 'idle';
    default: return 'ended';
  }
}

export function createDeskRouter(run: PcRunner | undefined) {
  const router = Router();

  async function command(args: string[]) {
    if (!run) return null;
    try {
      const result = await run(args);
      if (result.code !== 0) return null;
      return lastJsonLine(result.stdout);
    } catch {
      return null;
    }
  }

  async function sessions(): Promise<DeskSessions | null> {
    const status = agentStatusSchema.safeParse(await command(['agent-status']));
    if (!status.success) return null;
    const state: DeskSessions = { codex: 'idle', claude: 'idle' };
    for (const { agent, phase, folder } of status.data.sessions) {
      const tool = deskToolSchema.safeParse(agent);
      if (tool.success && folder == null) state[tool.data] = deskState(phase);
    }
    return state;
  }

  router.get('/', async (_req, res) => {
    res.set('Cache-Control', 'no-store');
    const state = await sessions();
    if (!state) return res.status(503).json({ error: 'desk-unavailable' });
    res.json(state);
  });

  router.post('/:tool/:action', async (req, res) => {
    const tool = deskToolSchema.safeParse(req.params.tool);
    const action = deskActionSchema.safeParse(req.params.action);
    // A matching JSON body prevents form and other simple cross-origin POSTs.
    if (!tool.success || !action.success || req.body?.confirm !== action.data || req.body?.tool !== tool.data) {
      return res.status(400).json({ error: 'invalid-desk-tool' });
    }
    const result = agentResultSchema.safeParse(await command([`agent-${action.data}`, tool.data]));
    if (!result.success) return res.status(503).json({ error: 'desk-unavailable' });
    res.json(await sessions());
  });

  return router;
}
