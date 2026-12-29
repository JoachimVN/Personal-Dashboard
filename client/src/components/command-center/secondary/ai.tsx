import type { ReactNode } from 'react';
import type { AiUsageToolData, CommandCenterSlot } from '@personal-dashboard/shared';
import { UsageSparkline } from '../../../sections/ai/UsageHistoryChart';
import { WEEKLY_MS } from '../../../sections/ai/UsageMeter';
import type { AiUsageByTool } from '../useCommandCenterData';
import { AiToolMark } from './fallback';

const DAY_MS = 24 * 60 * 60_000;

type AiUsageRender = Extract<CommandCenterSlot['render'], { type: 'ai-usage-tool' }>;

function aiToolColor(toolId: AiUsageRender['toolIds'][number]): string {
  return toolId === 'codex' ? 'var(--color-codex)' : 'var(--color-claude)';
}

/** One sparkline per tool; several overlay in one box — same time window, same fixed 0–100% scale. */
export function AiUsageTrend({ render, aiUsage }: Readonly<{
  render: AiUsageRender;
  aiUsage: AiUsageByTool;
}>): ReactNode {
  const now = Date.now();
  const lines = render.toolIds
    .map(toolId => ({ toolId, history: aiUsage[toolId]?.history }))
    .filter((line): line is { toolId: AiUsageRender['toolIds'][number]; history: AiUsageToolData['history'] } =>
      Boolean(line.history?.length));
  if (!lines.length) return null;
  return <UsageSparkline now={now}
    series={lines.map(({ toolId, history }) => ({
      id: toolId, label: toolId === 'claude' ? 'Claude' : 'Codex', color: aiToolColor(toolId), points: history,
    }))}
    metric={render.metric === 'fiveHour' ? 'fiveHourUsedPercent' : 'weeklyUsedPercent'}
    windowMs={render.metric === 'fiveHour' ? DAY_MS : WEEKLY_MS} />;
}

export function AiUsageSecondary({ slot, aiUsage }: Readonly<{ slot: CommandCenterSlot; aiUsage: AiUsageByTool }>): ReactNode {
  if (slot.render.type !== 'ai-usage-tool') return null;
  if (!slot.render.toolIds.some(tool => aiUsage[tool]?.history.length)) return null;
  const toolIds = slot.render.toolIds;
  return <div className="command-secondary-ai mt-4">
    <div className="flex shrink-0 flex-col items-center gap-2">
      {toolIds.map((toolId) => <AiToolMark key={toolId} accent={toolId} className="h-10 w-10" />)}
    </div>
    <div className="min-w-0 flex-1">
      <p className="command-hero-title text-sm font-semibold text-ink">{slot.title}</p>
      <div className="mt-2"><AiUsageTrend render={slot.render} aiUsage={aiUsage} /></div>
      <p className="mt-1.5 text-[11px] tabular-nums text-ink-faint">{slot.detail}</p>
    </div>
  </div>;
}
