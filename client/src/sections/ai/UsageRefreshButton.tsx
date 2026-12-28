import { useRef } from 'react';
import { AiGlyph } from './AiGlyph';
import './usage-refresh.css';

interface UsageRefreshButtonProps {
  label: string;
  refreshing: boolean;
  onRefresh: () => Promise<void>;
}

export function UsageRefreshButton({
  label,
  refreshing,
  onRefresh,
}: Readonly<UsageRefreshButtonProps>) {
  const inFlight = useRef(false);
  return (
    <button
      type="button"
      className="usage-refresh-button inline-flex h-9 w-9 items-center justify-center text-ink-muted"
      onClick={(event) => {
        // ToolRow lives inside SectionCard's clickable card on the overview page —
        // without this the click bubbles up and navigates away before the refresh shows.
        event.stopPropagation();
        event.preventDefault();
        if (refreshing || inFlight.current) return;
        inFlight.current = true;
        void onRefresh().finally(() => { inFlight.current = false; });
      }}
      aria-disabled={refreshing}
      aria-label={`Refresh ${label} usage`}
      title={`Refresh ${label} usage`}
      aria-busy={refreshing}
    >
      {refreshing ? (
        <svg className="h-4 w-4 shrink-0" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <circle className="usage-refresh-spinner" cx="12" cy="12" r="8" pathLength="100" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeDasharray="30 70" />
        </svg>
      ) : <AiGlyph name="refresh" className="h-4 w-4" />}
    </button>
  );
}
