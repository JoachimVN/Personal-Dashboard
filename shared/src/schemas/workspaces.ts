import { z } from 'zod';

export const workspaceIdSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/);
const timestamp = z.string().datetime({ offset: true });
const text = z.string().trim().min(1).max(160);

export const workspaceLinkSchema = z.string().max(2_048).refine((value) => {
  try {
    const url = new URL(value);
    return !url.username && !url.password && (
      url.protocol === 'https:' ||
      (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
    );
  } catch {
    return false;
  }
}, 'Expected an HTTPS address or a local HTTP address.');

export const workspaceSnapshotSchema = z.object({
  capturedAt: timestamp,
  facts: z.array(z.object({ label: text, value: text })).max(6).default([]),
});

export const workspaceDesktopSchema = z.object({
  observedAt: timestamp,
  active: z.array(workspaceIdSchema).max(16).default([]),
});

export const workspaceToolSchema = z.object({
  label: text,
  href: workspaceLinkSchema,
  mode: z.enum(['always', 'snapshot', 'live', 'local']).default('always'),
});

export const workspaceProjectSchema = z.object({
  id: workspaceIdSchema,
  title: text,
  home: workspaceLinkSchema.optional(),
  /** Avatar for the overview card, e.g. the game's art on the private app origin. */
  icon: workspaceLinkSchema.optional(),
  tools: z.array(workspaceToolSchema).min(1).max(12),
});

export const workspaceRunRequestSchema = z.object({
  project: workspaceIdSchema,
  target: z.enum(['pi', 'windows']),
  battles: z.number().int().min(1).max(500),
  seed: z.number().int().min(0).max(2_147_483_647),
});

export const workspaceRunSchema = workspaceRunRequestSchema.extend({
  id: z.uuid(),
  status: z.enum(['running', 'completed', 'failed', 'interrupted']),
  startedAt: timestamp,
  finishedAt: timestamp.optional(),
  output: z.string().max(12_000).optional(),
});

export const workspaceBoardSchema = z.object({
  desktop: z.enum(['online', 'offline', 'unknown']),
  projects: z.array(workspaceProjectSchema.extend({
    available: z.boolean(),
    active: z.boolean(),
    snapshot: workspaceSnapshotSchema.nullable(),
    targets: z.array(z.object({
      id: workspaceRunRequestSchema.shape.target,
      ready: z.boolean(),
    })),
  })).min(1),
  runs: z.array(workspaceRunSchema),
});

export type WorkspaceBoard = z.infer<typeof workspaceBoardSchema>;
export type WorkspaceRun = z.infer<typeof workspaceRunSchema>;
