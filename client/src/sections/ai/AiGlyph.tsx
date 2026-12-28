import type { ReactNode } from 'react';

export type AiGlyphName = 'refresh' | 'clock' | 'pause' | 'play' | 'link' | 'cancel' | 'bolt' | 'queue' | 'check' | 'shield';
const glyphs: Record<AiGlyphName, ReactNode> = {
  refresh: <><path d="M20 11a8 8 0 1 0-2.2 6.5"/><path d="M20 4v7h-7"/></>,
  clock: <><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></>,
  pause: <><path d="M9 5v14M15 5v14"/></>,
  play: <path d="m8 5 12 7-12 7z"/>,
  link: <><path d="M14 5h5v5M19 5l-9 9"/><path d="M12 5H6a1 1 0 0 0-1 1v12a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-6"/></>,
  cancel: <path d="m7 7 10 10M17 7 7 17"/>,
  bolt: <path d="m13 2-9 12h7l-1 8 10-12h-7z"/>,
  queue: <><path d="M4 6h16M4 12h16M4 18h9"/><circle cx="18" cy="18" r="2"/></>,
  check: <path d="m5 12 4 4L19 6"/>,
  shield: <><path d="m12 3 8 3v6c0 4-3 7-8 9-5-2-8-5-8-9V6z"/><path d="m8 12 3 3 5-6"/></>,
};
export function AiGlyph({ name, className = 'h-4 w-4' }: Readonly<{ name: AiGlyphName; className?: string }>) {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={`shrink-0 ${className}`}>{glyphs[name]}</svg>;
}
