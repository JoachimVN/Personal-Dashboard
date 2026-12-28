/** Don't start desktop metadata work just because the home card is visible. */
export function RemyOverview() {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
      <span className="font-medium text-ink">Project progress</span>
      <span className="text-ink-faint">·</span>
      <span className="text-ink-muted">Agent handoffs, builds and native tests</span>
    </div>
  );
}
