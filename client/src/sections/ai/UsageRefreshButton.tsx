import { AiGlyph } from './AiGlyph';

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
  return (
    <button
      type="button"
      className="inline-flex h-9 w-9 items-center justify-center rounded-full bg-transparent text-ink-muted transition-colors hover:text-ink active:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--color-accent-ai) disabled:cursor-wait disabled:opacity-60 [-webkit-tap-highlight-color:transparent]"
      onClick={(event) => {
        // ToolRow lives inside SectionCard's whole-card <a> on the overview page —
        // without this the click bubbles up and navigates away before the refresh shows.
        event.stopPropagation();
        event.preventDefault();
        void onRefresh();
      }}
      disabled={refreshing}
      aria-label={`Refresh ${label} usage`}
      title={`Refresh ${label} usage`}
      aria-busy={refreshing}
    >
      <AiGlyph name="refresh" className={`h-4 w-4 ${refreshing ? 'motion-safe:animate-spin' : ''}`} />
    </button>
  );
}
