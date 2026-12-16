import { z } from 'zod';

export const deskToolSchema = z.enum(['codex', 'claude']);
export type DeskTool = z.infer<typeof deskToolSchema>;
export const deskActionSchema = z.enum(['start', 'stop']);
export type DeskAction = z.infer<typeof deskActionSchema>;

const deskStateSchema = z.enum(['idle', 'starting', 'open', 'stopping', 'ended']);
export const deskSessionsSchema = z.object({ codex: deskStateSchema, claude: deskStateSchema });
export type DeskSessions = z.infer<typeof deskSessionsSchema>;
