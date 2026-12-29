import { motion } from 'motion/react';
import { accentStyle, type SectionDef } from './registry';
import { DETAIL_BODY_ENTER, PAGE_EXIT, SECTION_MORPH_TRANSITION } from './transitions';
import { OVERVIEW_HREF } from '../router';
import { ThemeToggle } from '../components/ThemeToggle';

/**
 * Expanded full view of one section. The header bar shares layoutIds with the overview's
 * SectionCard, so opening a section morphs the card into this header.
 */
export function SectionView({ section, anchor }: Readonly<{ section: SectionDef; anchor?: string }>) {
  return (
    <motion.div
      className="col-start-1 row-start-1 min-w-0"
      style={accentStyle(section)}
      initial={false}
      animate={{ opacity: 1 }}
      exit={PAGE_EXIT}
    >
      <motion.header
        layoutId={`section-${section.id}`}
        transition={SECTION_MORPH_TRANSITION}
        className={section.id === 'ai'
          ? 'detail-header ai-ledger-nav relative z-10 flex items-center gap-3'
          : 'detail-header glass relative z-10 mb-6 flex items-center gap-3 rounded-[1.5rem] p-3 pr-4 sm:mb-8'}
      >
        <a
          href={OVERVIEW_HREF}
          aria-label="Back to overview"
          className="detail-back grid h-10 w-10 place-items-center rounded-2xl text-xl leading-none text-ink-muted transition hover:text-ink"
        >
          ←
        </a>
        <span className="h-7 w-px bg-card-border" />
        <div>
          {section.id !== 'ai' && <span className="block text-[9px] font-semibold uppercase tracking-[0.2em] text-ink-faint">{section.label}</span>}
          <motion.p
            layoutId={`section-title-${section.id}`}
            transition={SECTION_MORPH_TRANSITION}
            className="text-sm font-semibold tracking-tight text-ink"
          >
            {section.title}
          </motion.p>
        </div>
        <div className="ml-auto flex items-center gap-3 text-[11px] text-ink-faint">
          <ThemeToggle />
        </div>
      </motion.header>
      <motion.div
        initial={{ opacity: 0, y: 10 }}
        animate={DETAIL_BODY_ENTER}
        exit={{ opacity: 0, y: 6, transition: { duration: 0.12 } }}
      >
        <section.Detail anchor={anchor} />
      </motion.div>
    </motion.div>
  );
}
