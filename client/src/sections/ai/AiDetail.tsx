import { useEffect, useState } from 'react';
import { isWidgetDisabled } from '../../components/WidgetCard';
import { RemyDetail } from '../remy/RemyDetail';
import { useRemyAvailability } from '../remy/remyAccess';
import { AiNews } from './AiNews';
import { AiWorkspace, DeskSessionStrip, useDeskSessions } from './AiWorkspace';
import {
  CapacityLedger, localResetTime, nextCapacityReset, remainingTime, useCapacityProviders, windows,
  type CapacityProviders, type Tool,
} from './CapacityLedger';
import { RecoveryConfirmation, RecoveryControls, RecoveryRow, useCodexRecovery } from './CodexRecoveryPanel';
import { ProviderSwitch } from './ProviderAutoContinue';
import { groupRows } from './recoveryRows';
import { groupRecoverySchedule } from './recoverySchedule';
import { useResetClock } from './ResetCaption';
import { UsageHistoryChart } from './UsageHistoryChart';

function UsageHistory({ providers, now }: Readonly<{ providers: CapacityProviders; now: number }>) {
  const [key, setKey] = useState<(typeof windows)[number]['key']>('fiveHour');
  const choices = windows.filter(window => window.key !== 'modelWeekly' ||
    providers.some(({ envelope }) => envelope?.data?.history.some(point => point.modelWeeklyUsedPercent !== undefined)));
  const selected = choices.find(window => window.key === key) ?? choices[0];
  const series = providers.filter(({ envelope, tool }) =>
    !isWidgetDisabled(envelope) && (selected.key !== 'modelWeekly' || tool.desk === 'claude'),
  ).map(({ tool, envelope }) => ({
    id: tool.desk, label: tool.label, color: tool.color, points: envelope?.data?.history ?? [],
  }));

  return (
    <section className="ai-ledger-history" aria-labelledby="ai-history-title">
      <header className="ai-ledger-section-heading"><h2 id="ai-history-title">Usage history</h2></header>
      <div className="ai-ledger-metrics" role="group" aria-label="History window">
        {choices.map(window => <button key={window.key} type="button" aria-pressed={selected.key === window.key} onClick={() => setKey(window.key)}>
          {window.key === 'modelWeekly' ? 'Claude model weekly' : window.label}
        </button>)}
      </div>
      <UsageHistoryChart key={selected.key} series={series} metric={selected.metric} days={selected.days} now={now} />
    </section>
  );
}

export function AiDetail({ anchor }: Readonly<{ anchor?: string }>) {
  const providers = useCapacityProviders();
  const sessions = useDeskSessions();
  const recovery = useCodexRecovery();
  const remyAccess = useRemyAvailability();
  const [remyOpen, setRemyOpen] = useState(anchor === 'remy');
  useEffect(() => { if (anchor === 'remy') setRemyOpen(true); }, [anchor]);
  const now = useResetClock();
  const { current, olderExceptions } = groupRows(recovery.data?.pending ?? []);
  const { scheduled, unscheduled } = groupRecoverySchedule(current, now);
  const nextReset = nextCapacityReset(providers, now);
  const claude = recovery.claude;
  const codexEnabled = recovery.data?.enabled === true;

  function autoResume(tool: Tool) {
    return tool.desk === 'claude' ? (
      <ProviderSwitch label={tool.label} checked={claude.data?.managed ? null : claude.data?.enabled ?? null}
        disabled={claude.busy || !!claude.data?.managed} onChange={claude.change}
        title="Claude user default on Windows" />
    ) : (
      <ProviderSwitch label={tool.label} checked={recovery.data ? codexEnabled : null}
        disabled={!recovery.fresh || recovery.busy}
        onChange={() => codexEnabled ? void recovery.run('pause') : recovery.setConfirmResume(true)}
        title="Codex recovery watcher" />
    );
  }

  return (
    <div className="ai-ledger">
      <AiWorkspace />
      <div className="ai-ledger-layout">
        <section className="ai-ledger-main" aria-labelledby="ai-ledger-title">
          <header className="ai-ledger-title">
            <div>
              <h1 id="ai-ledger-title">Capacity</h1>
              <span className="sr-only">Usage and resets shown in your local time.</span>
            </div>
            {nextReset !== null && <div className="ai-ledger-next">
              <span>Next reset</span>
              <time dateTime={new Date(nextReset).toISOString()} title={localResetTime(nextReset, now)}>{remainingTime(nextReset, now)}</time>
            </div>}
          </header>
          <CapacityLedger providers={providers} now={now}
            sessions={tool => <DeskSessionStrip tool={tool.desk} label={tool.label} desk={sessions} />}
            autoResume={recovery.visibility === 'visible' ? autoResume : undefined} />
          <RecoveryConfirmation recovery={recovery} />
          {remyAccess && <a className="ai-ledger-jump" href="#/ai/remy" onClick={() => {
            setRemyOpen(true);
            if (anchor !== 'remy') return;
            const remy = document.getElementById('ai-remy');
            remy?.focus({ preventScroll: true });
            remy?.scrollIntoView({ block: 'start' });
          }}>Remy project activity <span aria-hidden>↓</span></a>}
        </section>
        <div className="ai-ledger-rail">
          <RecoveryControls recovery={recovery} unscheduled={unscheduled} olderExceptions={olderExceptions}
            scheduled={scheduled.length > 0 && (
              <div className="ai-ledger-queue-groups">
                {scheduled.map(([at, rows]) => (
                  <div className="ai-ledger-queue-group" key={at}>
                    <h3><time dateTime={new Date(at).toISOString()}>{localResetTime(at, now)}</time>
                      <span className="ai-ledger-count"><span className="sr-only">In </span>{remainingTime(at, now)}</span>
                    </h3>
                    <ul>{rows.map(row => <RecoveryRow key={row.interruptionId} row={row}
                      busy={!recovery.fresh || recovery.busy}
                      showRecheck={!recovery.data?.earlyRecheckEnabled || !recovery.data?.liveAccount}
                      run={(action, id) => void recovery.run(action, id)} />)}</ul>
                  </div>
                ))}
              </div>
            )} />
          <UsageHistory providers={providers} now={now} />
        </div>
        {remyAccess && <RemyDetail jump={anchor === 'remy'} open={remyOpen} onOpenChange={setRemyOpen} />}
        <AiNews variant="ledger" />
      </div>
    </div>
  );
}
