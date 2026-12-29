import type { ReactNode } from 'react';
import type { AiUsageToolData } from '@personal-dashboard/shared';
import { isWidgetDisabled } from '../../components/WidgetCard';
import { formatCompactNumber } from '../../lib/format';
import { useWidget, type WidgetState } from '../../useWidget';
import { AuthRequiredNote } from './AuthRequiredNote';
import { describeReset, quotaReportPredatesElapsedReset } from './resetTime';
import { AI_TOOLS } from './tools';
import { FIVE_HOUR_MS, WEEKLY_MS, UsageBar, paceElapsedPercent } from './UsageMeter';
import { UsageRefreshButton } from './UsageRefreshButton';
import './ledger.css';

export type Tool = (typeof AI_TOOLS)[number];
type Provider = WidgetState<AiUsageToolData> & { tool: Tool };
export type WindowKey = 'fiveHour' | 'weekly' | 'modelWeekly';

export const windows = [
  { key: 'fiveHour', metric: 'fiveHourUsedPercent', label: '5-hour', duration: FIVE_HOUR_MS, days: 7, color: 'fastColor' },
  { key: 'weekly', metric: 'weeklyUsedPercent', label: 'Weekly', duration: WEEKLY_MS, days: 30, color: 'color' },
  { key: 'modelWeekly', metric: 'modelWeeklyUsedPercent', label: 'Model weekly', duration: WEEKLY_MS, days: 7, color: 'modelColor' },
] as const;

export const date = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
export const clock = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const timestamp = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

export function remainingTime(at: number, now: number) {
  const minutes = Math.ceil((at - now) / 60_000);
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor(minutes % 1440 / 60);
  const remainder = minutes % 60;
  if (days) return `${days}d${hours ? ` ${hours}h` : ''}`;
  return [hours && `${hours}h`, remainder && `${remainder}m`].filter(Boolean).join(' ');
}

export function localResetTime(at: number, now: number) {
  return describeReset(new Date(at).toISOString(), now, undefined, undefined, 'schedule')?.clock ?? 'Unknown';
}

export function useCapacityProviders() {
  const claude = useWidget<AiUsageToolData>(AI_TOOLS[0].id);
  const codex = useWidget<AiUsageToolData>(AI_TOOLS[1].id);
  return [{ ...claude, tool: AI_TOOLS[0] }, { ...codex, tool: AI_TOOLS[1] }] satisfies Provider[];
}
export type CapacityProviders = ReturnType<typeof useCapacityProviders>;

export function ProviderIcon({ tool }: Readonly<{ tool: Tool }>) {
  const Icon = tool.icon;
  return <Icon className="h-4 w-4 shrink-0" style={{ color: 'iconColor' in tool ? tool.iconColor : tool.color }} />;
}

function readData({ envelope }: Provider) {
  return envelope?.status === 'ready' || envelope?.status === 'stale' ? envelope.data : undefined;
}

function ProviderObservation({ provider, now, openOverview }: Readonly<{ provider: Provider; now: number; openOverview?: boolean }>) {
  const { tool, envelope, offline, refresh, refreshing } = provider;
  const data = readData(provider);
  const disabled = isWidgetDisabled(envelope);
  const observed = data?.asOf;
  const stale = offline || envelope?.status === 'stale' || quotaReportPredatesElapsedReset(
    observed, [data?.fiveHour?.resetsAt, data?.weekly?.resetsAt, data?.modelWeekly?.resetsAt], now,
  );
  const status = disabled ? 'Tracking off'
    : offline ? 'Dashboard offline'
    : !envelope || envelope.status === 'loading' ? 'Checking usage…'
    : envelope.status === 'error' || !data?.available ? 'Usage unavailable'
    : stale ? 'Last read' : observed ? null : 'Read time unavailable';

  return (
    <>
      <div className="ai-ledger-provider" title={observed ? `Account reading: ${timestamp.format(new Date(observed))}` : undefined}>
        <ProviderIcon tool={tool} /><span>{tool.label}</span>
        {!disabled && <UsageRefreshButton label={tool.label} refreshing={refreshing} onRefresh={refresh} />}
        {openOverview && <a href="#/ai" className="ai-ledger-open-page" aria-label="Open full AI page" title="Open full AI page"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true"><path d="M6 18 18 6M6 6h12v12" /></svg></a>}
      </div>
      {status && <div className="ai-ledger-note">
        {status}{observed && <> · <time dateTime={observed} title={timestamp.format(new Date(observed))}>{localResetTime(Date.parse(observed), now)}</time></>}
      </div>}
      <AuthRequiredNote envelope={envelope} />
    </>
  );
}

function CapacityCell({ provider, window, now, compact }: Readonly<{
  provider: Provider; window: (typeof windows)[number]; now: number; compact: boolean;
}>) {
  const data = readData(provider);
  if (!data?.available) return <div className="ai-ledger-capacity"><span className="ai-ledger-window-label">{window.label}</span><span className="ai-ledger-note">Unavailable</span></div>;
  const limit = data[window.key];
  const tokens = window.key === 'modelWeekly' ? undefined : data.tokens?.[window.key];

  if (!limit) {
    if (window.key === 'modelWeekly') return <div className="ai-ledger-capacity"><span className="ai-ledger-window-label">{window.label}</span><span className="ai-ledger-note">No limit reported</span></div>;
    const status = data[window.key === 'fiveHour' ? 'fiveHourStatus' : 'weeklyStatus'];
    return <div className="ai-ledger-capacity">
      <span className="ai-ledger-window-label">{window.label}</span>
      <span className="ai-ledger-note">{status === 'unlimited' ? 'Temporarily unlimited' : 'No reset reported'}</span>
      {tokens !== undefined && <p className="ai-ledger-note">{formatCompactNumber(tokens)} tokens</p>}
    </div>;
  }

  const at = Date.parse(limit.resetsAt);
  const elapsed = at <= now;
  const reset = describeReset(limit.resetsAt, now, undefined, undefined, window.key === 'fiveHour' ? 'short' : 'weekly');
  return (
    <div className="ai-ledger-capacity">
      {window.key === 'modelWeekly' && <p className="ai-ledger-note">{data.modelWeekly?.model}</p>}
      <div className="ai-ledger-quota-heading">
        <span className="ai-ledger-window-label">{window.label}</span>
        <div className="ai-ledger-percent" data-provider={provider.tool.desk} data-limit={limit.usedPercent >= 100} aria-label={`${Math.round(limit.usedPercent)}% used`}>{Math.round(limit.usedPercent)}%<span className="sr-only"> used</span></div>
      </div>
      <UsageBar color={provider.tool[window.color]} percent={limit.usedPercent}
        pace={!elapsed ? paceElapsedPercent(limit.resetsAt, window.duration, now) : undefined} />
      <div className="ai-ledger-reset">
        <time dateTime={limit.resetsAt} title={timestamp.format(at)}>{elapsed ? 'Reported reset · ' : ''}{reset?.clock}</time>
        {!elapsed && <span className="ai-ledger-count"><span className="sr-only">Resets in </span>{remainingTime(at, now)}</span>}
      </div>
      {!compact && tokens !== undefined && <p className="ai-ledger-note">{formatCompactNumber(tokens)} tokens</p>}
    </div>
  );
}

export function nextCapacityReset(providers: CapacityProviders, now: number) {
  const times = providers.flatMap(provider => windows.map(({ key }) => Date.parse(readData(provider)?.[key]?.resetsAt ?? '')))
    .filter(at => at > now);
  return times.length ? Math.min(...times) : null;
}

export function CapacityLedger({ providers, now, compact = false, sessions, autoResume }: Readonly<{
  providers: Provider[]; now: number; compact?: boolean;
  sessions?: (tool: Tool) => ReactNode; autoResume?: (tool: Tool) => ReactNode;
}>) {
  const visible = compact ? providers.filter(provider => !isWidgetDisabled(provider.envelope)) : providers;
  const quotaRows = windows.filter(({ key }) => key !== 'modelWeekly' || visible.some(provider => readData(provider)?.modelWeekly));
  if (!visible.length) return null;

  return (
    <table className={`ai-ledger-table${compact ? ' ai-ledger-table--compact' : ''}`}>
      <caption className="sr-only">Compare provider quota used</caption>
      <colgroup><col span={visible.length} /></colgroup>
      <thead><tr>
        {visible.map((provider, index) => <th key={provider.tool.desk} scope="col"><ProviderObservation provider={provider} now={now} openOverview={compact && index === visible.length - 1} /></th>)}
      </tr></thead>
      <tbody>
        {quotaRows.map(window => <tr key={window.key} data-window={window.key}>
          {visible.map(provider => <td key={provider.tool.desk}><CapacityCell provider={provider} window={window} now={now} compact={compact} /></td>)}
        </tr>)}
        {(sessions || autoResume) && <tr className="ai-ledger-session-row">
          {visible.map(({ tool }) => <td key={tool.desk}>
            <div className="ai-ledger-session-controls" data-provider={tool.desk}>
              {sessions?.(tool)}
              {autoResume && <div className="ai-ledger-resume-line"><span>Auto resume</span>{autoResume(tool)}</div>}
            </div>
          </td>)}
        </tr>}
      </tbody>
    </table>
  );
}
