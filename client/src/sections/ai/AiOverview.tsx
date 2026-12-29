import { CapacityLedger, useCapacityProviders } from './CapacityLedger';
import { useResetClock } from './ResetCaption';

export function AiOverview() {
  const providers = useCapacityProviders();
  const now = useResetClock();
  return <CapacityLedger providers={providers} now={now} compact />;
}
