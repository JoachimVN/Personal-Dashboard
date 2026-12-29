import { Router } from 'express';
import { z } from 'zod';
import { isRecoveryOwner } from './codexRecovery.js';
import { lastJsonLine, type PcRunner } from './providers/pcControl.js';

const actionSchema = z.enum(['enable', 'disable']);
const statusSchema = z.object({
  ok: z.literal(true), enabled: z.boolean(), explicit: z.boolean(), managed: z.boolean(),
  scope: z.literal('windows-user-default'),
});
const errorSchema = z.object({
  ok: z.literal(false), error: z.enum([
    'invalid-action', 'invalid-settings', 'settings-busy', 'settings-changed',
    'managed-settings', 'unsupported-config-scope', 'settings-unavailable',
  ]),
});
const resultSchema = z.discriminatedUnion('ok', [statusSchema, errorSchema]);
type Action = z.infer<typeof actionSchema> | 'status';

export function claudeAutoContinueCommand(action: Action) {
  if (action !== 'status' && !actionSchema.safeParse(action).success) throw new Error('invalid-action');
  return ['exec', '--', "& (Join-Path $env:USERPROFILE 'GitHub\\Personal-Dashboard\\scripts\\pc-control\\claude-auto-continue.ps1') -Action " + action];
}

export function createClaudeAutoContinueBridge(run: PcRunner) {
  let tail: Promise<unknown> = Promise.resolve();
  return (action: Action) => {
    const result = tail.then(async () => {
      const output = await run(claudeAutoContinueCommand(action));
      const parsed = resultSchema.parse(lastJsonLine(output.stdout));
      if (parsed.ok && output.code !== 0) throw new Error('settings-unavailable');
      return parsed;
    });
    tail = result.catch(() => undefined);
    return result;
  };
}

export function createClaudeAutoContinueRouter(run: PcRunner, access: { ownerLogin: string; serveHost: string }) {
  const router = Router();
  const bridge = createClaudeAutoContinueBridge(run);
  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (!isRecoveryOwner(req, access)) return res.status(403).json({ error: 'recovery-forbidden' });
    next();
  });
  router.get('/', async (_req, res) => {
    try {
      const result = await bridge('status');
      res.status(result.ok ? 200 : 503).json(result);
    } catch { res.status(503).json({ error: 'settings-unavailable' }); }
  });
  router.post('/:action', async (req, res) => {
    const action = actionSchema.safeParse(req.params.action);
    const body = z.object({ confirm: actionSchema, scope: z.literal('windows-user-default') }).strict().safeParse(req.body);
    if (!action.success || !body.success || action.data !== body.data.confirm) {
      return res.status(400).json({ error: 'invalid-action' });
    }
    try {
      // No scheduled calls to this route: only exact, confirmed owner requests.
      const result = await bridge(action.data);
      res.status(result.ok ? 200 : result.error === 'managed-settings' || result.error === 'settings-changed' || result.error === 'settings-busy' ? 409 : 503).json(result);
    } catch { res.status(503).json({ error: 'settings-unavailable' }); }
  });
  return router;
}
