/** Format the provider's reported reset in the viewer's own time zone. Countdown
 * is elapsed real time, not wall-clock subtraction (important around DST). */
export function describeReset(
  resetAt: string | null | undefined,
  nowMs = Date.now(),
  locale?: string,
  timeZone?: string,
  window: "short" | "weekly" | "schedule" = "schedule",
): { clock: string; countdown: string | null; elapsed: boolean } | null {
  if (!resetAt) return null;
  const resetMs = Date.parse(resetAt);
  if (!Number.isFinite(resetMs) || !Number.isFinite(nowMs)) return null;
  const dayFormat = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: 'numeric', day: 'numeric' });
  function calendarDay(ms: number) {
    const parts = Object.fromEntries(dayFormat.formatToParts(ms).map(part => [part.type, part.value]));
    return Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day)) / 86400_000;
  }
  const daysAway = calendarDay(resetMs) - calendarDay(nowMs);
  const time = new Intl.DateTimeFormat(locale, { timeZone, hour: 'numeric', minute: '2-digit' }).format(resetMs);
  const date = new Intl.DateTimeFormat(locale, { timeZone, weekday: 'short', month: 'short', day: 'numeric' }).format(resetMs).replace(/,/g, '');
  let clock: string;
  if (window === 'short') clock = daysAway === 1 ? `Tomorrow ${time}` : daysAway === -1 ? `Yesterday ${time}` : daysAway < -1 ? `${date} ${time}` : time;
  else if (window === 'weekly') clock = daysAway === 0 ? `Today ${time}` : daysAway === 1 ? `Tomorrow ${time}` : `${date} ${time}`;
  else clock = daysAway === 0 ? time : `${date} ${time}`;
  const remaining = resetMs - nowMs;
  if (remaining <= 0) return { clock, countdown: null, elapsed: true };
  if (remaining > 24 * 3600_000) return { clock, countdown: null, elapsed: false };
  const minutes = Math.ceil(remaining / 60_000);
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return {
    clock,
    countdown: hours ? `${hours}h${rest ? ` ${rest}m` : ''}` : `${rest}m`,
    elapsed: false,
  };
}

/** The report predates one of its now-elapsed reset deadlines. A newer
 * envelope poll is not itself a fresh provider quota observation. */
export function quotaReportPredatesElapsedReset(asOf: string | undefined, resets: Array<string | undefined>, now = Date.now()): boolean {
  const observed = Date.parse(asOf ?? '');
  return Number.isFinite(observed) && resets.some(reset => {
    const deadline = Date.parse(reset ?? '');
    return Number.isFinite(deadline) && observed < deadline && deadline <= now;
  });
}
