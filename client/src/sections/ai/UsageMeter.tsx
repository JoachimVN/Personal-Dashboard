import { useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { motion } from 'motion/react';

export const FIVE_HOUR_MS = 5 * 60 * 60_000;
export const WEEKLY_MS = 7 * 24 * 60 * 60_000;

/** Fraction of the rolling window elapsed, assuming resetsAt = window start + durationMs. */
export function paceElapsedPercent(resetsAt: string, durationMs: number, now = Date.now()) {
  const remainingMs = new Date(resetsAt).getTime() - now;
  const elapsedMs = durationMs - remainingMs;
  return Math.max(0, Math.min(100, (elapsedMs / durationMs) * 100));
}

function paceLabel(percent: number, pace: number) {
  return `${Math.round(percent)}% used · ${Math.round(pace)}% elapsed`;
}

/** Floats above (or, near the top of the viewport, below) the marker. Rendered via a portal to
 * `document.body` rather than as a normal absolutely-positioned child: the bars live inside cards
 * with `overflow-hidden` (see SectionCard), which would silently clip a tooltip positioned inside
 * that tree. Position comes from a live `getBoundingClientRect()` on the marker, so it tracks the
 * marker's actual screen position regardless of layout. */
function PaceTooltip({ anchorRect, percent, pace }: Readonly<{ anchorRect: DOMRect; percent: number; pace: number }>) {
  const gap = 8;
  // Not enough room to sit above without clipping against the top of the viewport — flip below.
  const placeBelow = anchorRect.top < 72;
  const top = placeBelow ? anchorRect.bottom + gap : anchorRect.top - gap;
  const left = Math.min(Math.max(anchorRect.left + anchorRect.width / 2, 90), window.innerWidth - 90);

  return createPortal(
    <div
      role="tooltip"
      className="glass pointer-events-none fixed z-50 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-[11px] leading-tight"
      style={{ left, top, transform: `translate(-50%, ${placeBelow ? '0' : '-100%'})` }}
    >
      <p className="font-semibold tabular-nums text-ink">{paceLabel(percent, pace)}</p>
    </div>,
    document.body,
  );
}

/** Marks how far through the window we'd be at a perfectly linear usage rate, so where the fill
 * ends relative to this line shows pace at a glance. One fixed appearance regardless of ahead/behind
 * — status is conveyed by the hover tooltip instead of by color — with a canvas-colored halo so it
 * stays visible against both the colored fill and the bare track, and drawn taller than the bar so
 * it reads as a tick mark rather than blending into the bar's edge. The hit target is widened past
 * the visible 3px line so it's actually hoverable/tappable. */
function PaceMarker({ pace, percent }: Readonly<{ pace: number; percent: number }>) {
  const ref = useRef<HTMLButtonElement>(null);
  const [anchorRect, setAnchorRect] = useState<DOMRect | null>(null);

  const show = () => setAnchorRect(ref.current?.getBoundingClientRect() ?? null);
  const hide = () => setAnchorRect(null);

  return (
    <>
      <button
        ref={ref}
        type="button"
        aria-label={paceLabel(percent, pace)}
        onMouseEnter={show}
        onMouseLeave={hide}
        onFocus={show}
        onBlur={hide}
        className="absolute -top-[3px] h-[calc(100%+6px)] w-[9px] -translate-x-1/2 cursor-help appearance-none border-0 bg-transparent p-0"
        style={{ left: `${pace}%` }}
      >
        <span
          className="mx-auto block h-full w-[3px] rounded-full"
          style={{ backgroundColor: 'var(--color-ink)', opacity: 0.85, boxShadow: '0 0 0 1.5px var(--color-canvas)' }}
        />
      </button>
      {anchorRect && <PaceTooltip anchorRect={anchorRect} percent={percent} pace={pace} />}
    </>
  );
}

/** Fill bar shared by the full meter and the overview lane. The pace marker is a sibling of the
 * clipped fill track (not inside it) so it can extend past the bar's height without being cut off
 * by the track's rounded-corner clipping. */
export function UsageBar({
  percent,
  color,
  pace,
}: Readonly<{
  percent: number;
  color: string;
  pace?: number;
}>) {
  return (
    <div className="relative h-1.5">
      <div className="absolute inset-0 overflow-hidden rounded-full bg-track">
        <motion.div
          className="h-full rounded-full"
          initial={{ width: 0 }}
          animate={{ width: `${percent}%` }}
          style={{ backgroundColor: color }}
        />
      </div>
      {pace !== undefined && <PaceMarker pace={pace} percent={percent} />}
    </div>
  );
}
