import { useEffect, useState } from 'react';
import { describeReset } from './resetTime';

/** Local timer only: never fetch usage just to update the countdown. */
export function useResetClock() {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const tick = () => setNow(Date.now());
    const timer = window.setInterval(tick, 15_000);
    document.addEventListener('visibilitychange', tick);
    return () => { window.clearInterval(timer); document.removeEventListener('visibilitychange', tick); };
  }, []);
  return now;
}

export function ResetCaption({ resetsAt, stale = false, schedule = false, windowMs }: Readonly<{ resetsAt?: string | null; stale?: boolean; schedule?: boolean; windowMs?: number }>) {
  const now = useResetClock();
  const reset = describeReset(resetsAt, now, undefined, undefined, schedule || !windowMs ? "schedule" : windowMs <= 24 * 3600_000 ? "short" : "weekly");
  if (!reset) return <span className="text-[11px] text-ink-faint">{schedule ? "Unavailable" : "No reset reported"}</span>;
  return (
    <span className="inline-flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] leading-tight text-ink-muted tabular-nums">
      <span title={stale || reset.elapsed ? "Last reported reset time" : schedule ? "Scheduled check" : "Scheduled reset"}>{!schedule && (reset.elapsed ? "Reset " : <span className="sr-only">Reset </span>)}<time dateTime={resetsAt!}>{reset.clock}</time></span>
      {reset.elapsed ? schedule && <span className="text-amber-400">· Due</span> : reset.countdown && <span className="font-semibold text-ink">· {reset.countdown}</span>}

    </span>
  );
}
