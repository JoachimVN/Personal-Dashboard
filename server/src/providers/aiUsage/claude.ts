import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { setImmediate as yieldToEventLoop } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { aiUsageToolSchema, type AiUsageToolData, type UsageHistoryPoint } from '@personal-dashboard/shared';
import { ProviderAuthError, type Provider, type ProviderSnapshot } from '../../scheduler.js';
import type { UsageHistoryStore } from '../../usageHistory.js';
import {
  cleanupProbeSession,
  ensurePtySpawnHelper,
  FIVE_HOUR_MS,
  jsonlFiles,
  limit,
  loadUsageSnapshot,
  MONTH_ABBREVIATIONS,
  ptyProbeEnv,
  resolveProbeExecutable,
  recordHistorySafely,
  stripTerminalControls,
  WEEKLY_MS,
  WS,
  type UsageSnapshot,
} from './shared.js';

function claudeProjectsDir(): string {
  return path.join(process.env.CLAUDE_CONFIG_DIR ?? path.join(os.homedir(), '.claude'), 'projects');
}

// This probe is a throwaway process reading a local screen, not a session the user opened — it
// shouldn't show up as one of "your sessions" on claude.ai/code or the mobile app the way a real
// terminal session does. `--settings` layers this on top of (never replaces) the user's own
// settings files, so their real interactive sessions keep Remote Control exactly as configured.
// The Chrome integration can prompt on startup before the input for /usage is available.
const PROBE_ARGS = ['--settings', JSON.stringify({ disableRemoteControl: true }), '--ax-screen-reader', '--no-chrome'];

const claudeTranscriptEntrySchema = z.object({
  type: z.literal('assistant'),
  timestamp: z.string(),
  message: z.object({
    usage: z.object({
      input_tokens: z.number(),
      output_tokens: z.number().optional(),
      cache_creation_input_tokens: z.number().optional(),
      cache_read_input_tokens: z.number().optional(),
    }),
  }),
});

type ClaudeTokenTotals = { fiveHour: number; weekly: number };

/** Local transcript counts are a fallback only, never part of the live quota probe.
 * A busy week can contain gigabytes of JSONL, including enormous tool responses.
 * Stream one file at a time and discard incomplete results instead of showing a
 * guessed zero or a partial total as a real reading. The caller bounds the budget.
 */
export async function claudeTokenTotals(
  projectsDir = claudeProjectsDir(),
  signal?: AbortSignal,
  now = Date.now(),
): Promise<ClaudeTokenTotals | undefined> {
  let fiveHour = 0;
  let weekly = 0;
  try {
    signal?.throwIfAborted();
    const files = await jsonlFiles(projectsDir);
    const recentFiles = (
      await Promise.all(files.map(async (file) => ({ file, mtime: (await stat(file)).mtimeMs })))
    ).filter(({ mtime }) => now - mtime < WEEKLY_MS);
    for (const { file } of recentFiles) {
      signal?.throwIfAborted();
      const stream = createReadStream(file, { encoding: 'utf8', signal });
      const lines = createInterface({ input: stream, crlfDelay: Infinity });
      let lineCount = 0;
      try {
        for await (const line of lines) {
          // Yield periodically even if a stream already has many buffered lines.
          if (++lineCount % 64 === 0) await yieldToEventLoop();
          signal?.throwIfAborted();
          if (!line.includes('"usage"') || !line.includes('"assistant"')) continue;
          // Parsing a single enormous JSON object also blocks Node's event loop.
          // Missing that line could make a subtotal misleading, so omit the fallback.
          if (line.length > 8 * 1024 * 1024) return undefined;
          let entry;
          try {
            entry = claudeTranscriptEntrySchema.parse(JSON.parse(line));
          } catch {
            continue;
          }
          const age = now - Date.parse(entry.timestamp);
          if (!Number.isFinite(age) || age > WEEKLY_MS) continue;
          const { usage } = entry.message;
          const tokens = usage.input_tokens + (usage.output_tokens ?? 0)
            + (usage.cache_creation_input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0);
          weekly += tokens;
          if (age <= FIVE_HOUR_MS) fiveHour += tokens;
        }
      } finally {
        lines.close();
        stream.destroy();
      }
    }
    return { fiveHour, weekly };
  } catch {
    return undefined;
  }
}

export type ClaudeQuota = Pick<UsageSnapshot, 'fiveHour' | 'weekly' | 'modelWeekly' | 'fiveHourStatus' | 'weeklyStatus' | 'asOf'>;

/**
 * Recent Claude Code versions can return only run statistics from `claude -p "/usage"` when
 * an account is at its cap. That is not an authoritative zero-quota report, so retain the last
 * report that did include quota data. An explicit no-limits report has `asOf` and still replaces it.
 *
 * Retain actual reported timestamps and percentages as last-known data even
 * when their reset has passed. A missing report does not establish either the
 * next rolling window or its usage, so never manufacture a zero/new deadline.
 */
export function retainKnownClaudeQuota(live: ClaudeQuota, previous?: ClaudeQuota, now = Date.now()): ClaudeQuota {
  if (!previous) return live;
  // A failed live probe can rediscover a transcript from days ago. Never let
  // that overwrite a newer live or persisted observation.
  if (live.asOf && previous.asOf && Date.parse(live.asOf) < Date.parse(previous.asOf)) {
    return retainKnownClaudeQuota({ fiveHourStatus: 'unknown', weeklyStatus: 'unknown' }, previous, now);
  }

  // Backfill per window, not per report: a live read can genuinely capture one window (e.g. the
  // 5-hour block) while missing another (e.g. weekly didn't render in time), and that partial read
  // still stamps `asOf`. Gating backfill on "the whole report has no asOf" would let a real 5-hour
  // reading silently blow away a still-valid weekly one merely because weekly didn't parse this tick.
  const retainedFiveHour = live.fiveHourStatus === 'unknown' ? previous.fiveHour : undefined;
  const retainedWeekly = live.weeklyStatus === 'unknown' ? previous.weekly : undefined;
  const retainedModelWeekly = live.weeklyStatus === 'unknown' ? previous.modelWeekly : undefined;
  if (!retainedFiveHour && !retainedWeekly && !retainedModelWeekly) return live;

  return {
    fiveHour: retainedFiveHour ?? live.fiveHour,
    weekly: retainedWeekly ?? live.weekly,
    modelWeekly: retainedModelWeekly ?? live.modelWeekly,
    fiveHourStatus: retainedFiveHour ? previous.fiveHourStatus : live.fiveHourStatus,
    weeklyStatus: retainedWeekly ? previous.weeklyStatus : live.weeklyStatus,
    asOf: live.asOf ?? previous.asOf,
  };
}

/**
 * The interactive Usage screen reports reset times in the machine's own local time with no year,
 * e.g. "Jul 13 at 1:59am". A newer year-crossing panel includes an explicit year, e.g.
 * "Jan 2, 2027, 11pm"; preserve it. Otherwise resolving against the current year
 * and rolling forward if that lands in the past handles the Dec→Jan edge case correctly.
 */
function parseDatedResetAt(monthAbbr: string, day: string, hour: string, minute: string | undefined, meridiem: string, now = new Date(), year?: string): string | undefined {
  const monthIndex = MONTH_ABBREVIATIONS.indexOf(monthAbbr.toLowerCase());
  if (monthIndex === -1) return undefined;
  let hour24 = Number(hour) % 12;
  if (meridiem.toLowerCase() === 'pm') hour24 += 12;
  const candidate = new Date(year ? Number(year) : now.getFullYear(), monthIndex, Number(day), hour24, minute ? Number(minute) : 0);
  if (!year && candidate.getTime() < now.getTime() - 24 * 60 * 60_000) candidate.setFullYear(candidate.getFullYear() + 1);
  return Number.isNaN(candidate.getTime()) ? undefined : candidate.toISOString();
}

/**
 * The five-hour screen says only "Resets 5:20pm", so infer today or tomorrow locally.
 *
 * A real five-hour deadline can never be more than FIVE_HOUR_MS out from a live read, so only
 * trust "must mean tomorrow" when rolling forward lands within that reach (the legitimate case:
 * reading just after midnight against a window that started late the previous evening). Rolling
 * forward unconditionally — the original behavior — mistook an ordinary stale terminal render
 * (the probe capturing a render a few minutes old, already documented elsewhere in this file as a
 * known ConPTY/redraw-race issue) for "resets tomorrow," overshooting the real deadline by nearly a
 * full day. That inflated resetsAt then looked like the *next* on-time reset had happened "23
 * hours early," when the reset was normal and our own estimate was simply wrong. Left unrolled, a
 * same-day time that's merely a few minutes stale reads as "already reset" — corrected by the next
 * successful poll instead of compounding into a day-long error.
 */
function parseTimeOnlyResetAt(hour: string, minute: string | undefined, meridiem: string, now = new Date()): string | undefined {
  let hour24 = Number(hour) % 12;
  if (meridiem.toLowerCase() === 'pm') hour24 += 12;
  const candidate = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour24, minute ? Number(minute) : 0);
  const rolledToTomorrow = candidate.getTime() + 24 * 60 * 60_000;
  if (candidate.getTime() < now.getTime() && rolledToTomorrow - now.getTime() <= FIVE_HOUR_MS) {
    candidate.setDate(candidate.getDate() + 1);
  }
  return Number.isNaN(candidate.getTime()) ? undefined : candidate.toISOString();
}

const CURRENT_WEEK = String.raw`Current${WS}week${WS}\(`;
const ALL_MODELS_CLOSE = String.raw`all${WS}models${WS}\)`;

/**
 * When Anthropic's usage endpoint itself is rate-limited, the Usage screen still renders the last
 * numbers it had under a "Showing last-known usage as of 50m ago (rate limited — try again in a
 * moment)" banner. Those numbers are real but old; without this, `asOf` would be stamped "now" on
 * every poll and the widget would look perfectly fresh while quietly serving an hours-stale reading.
 */
const STALE_USAGE_BANNER = new RegExp(String.raw`last-known${WS}usage${WS}as${WS}of${WS}(\d+)${WS}(m|h|d)${WS}ago`, 'i');

/**
 * Once the CLI's refresh token expires, its footer reads "Not logged in · Run /login" and `/usage`
 * renders only the session cost table, never a quota. Left alone, the probe then waits out its whole
 * 35s timeout on every poll, which (with the transcript scan alongside it) overruns the provider's
 * 40s budget: the widget went stale for ~19 hours on 2026-10-05 reporting only `timeout`, and a
 * manual Refresh looked like a no-op. Recognizing the footer lets the probe stop at once and the
 * widget ask for a re-login instead.
 */
const LOGGED_OUT_FOOTER = new RegExp(`Not${WS}logged${WS}in`, 'i');

export function isClaudeLoggedOut(screen: string): boolean {
  return LOGGED_OUT_FOOTER.test(stripTerminalControls(screen));
}

function staleBannerAgeMs(amount: string, unit: string): number {
  const msPerUnit: Record<string, number> = { m: 60_000, h: 3_600_000, d: 86_400_000 };
  return Number(amount) * (msPerUnit[unit.toLowerCase()] ?? 60_000);
}

function parseUsageWindow(section: string, now: Date) {
  const used = /(\d{1,3}(?:\.\d{1,2})?)%\s*used/i.exec(section);
  // The weekly window's reset renders either as "Resets Aug 16 at 12am" (older) or "Resets Aug 16,
  // 12am" (current) — accept the separator as "at", a comma, or nothing so the newer comma format
  // still parses. Without a reset the whole window is dropped, which stalls the interactive probe's
  // "both windows parsed" finish check until it times out and discards an otherwise-complete screen.
  // The separator is one `[\s,]*` run around an optional literal "at" rather than two `\s*` runs
  // straddling it — the latter can split a space run two ways, which backtracks super-linearly.
  const datedReset = /Resets[\s,]*([a-z]{3})[\s,]*(\d{1,2})(?:[\s,]+(\d{4})(?=[\s,]))?[\s,]*(?:at[\s,]*)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)/i.exec(section);
  const timeOnlyReset = /Resets\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm)/i.exec(section);
  if (!used || (!datedReset && !timeOnlyReset)) return undefined;
  const resetsAt = datedReset
    ? parseDatedResetAt(datedReset[1], datedReset[2], datedReset[4], datedReset[5], datedReset[6], now, datedReset[3])
    : parseTimeOnlyResetAt(timeOnlyReset![1], timeOnlyReset![2], timeOnlyReset![3], now);
  return resetsAt ? limit(Number(used[1]), resetsAt) : undefined;
}

/**
 * The interactive Usage screen renders in place, redrawing the same header lines with updated
 * numbers as data comes in (e.g. an approximate figure first, then a corrected one once local
 * sessions finish scanning). The captured PTY stream is append-only, so every render is still
 * sitting in the buffer, oldest first — yield them newest-first so a caller can prefer the most
 * recent numbers (a non-global `.exec` would otherwise latch onto superseded ones) while still
 * having the earlier renders to fall back on when the newest is incomplete.
 */
function screenRenders(text: string): string[] {
  const headerRegex = new RegExp(`Current${WS}session`, 'gi');
  const indices: number[] = [];
  let match: RegExpExecArray | null;
  while ((match = headerRegex.exec(text))) {
    indices.push(match.index);
  }
  return indices.length === 0 ? [text] : indices.toReversed().map((index) => text.slice(index));
}

type UsageWindows = Pick<ClaudeQuota, 'fiveHour' | 'weekly' | 'modelWeekly'>;

/** Extract whichever quota windows one render of the screen carries. */
function parseUsageWindows(text: string, now: Date): UsageWindows {
  // Terminal cursor updates can erase visual spaces from the captured stream, so accept both
  // the readable UI labels and their compact `Currentsession` / `Currentweek(allmodels)` form.
  const sessionMatch = new RegExp(String.raw`Current${WS}session([\s\S]*?)(?=${CURRENT_WEEK}${WS}${ALL_MODELS_CLOSE}|$)`, 'i').exec(text);
  const weeklyMatches = [...text.matchAll(new RegExp(
    String.raw`${CURRENT_WEEK}${WS}${ALL_MODELS_CLOSE}([\s\S]*?)(?=${CURRENT_WEEK}|What's${WS}contributing|$)`, 'gi',
  ))];
  const modelMatch = new RegExp(
    String.raw`${CURRENT_WEEK}${WS}(?!${ALL_MODELS_CLOSE})([^)]+)\)([\s\S]*?)(?=${CURRENT_WEEK}|What's${WS}contributing|$)`,
    'i',
  ).exec(text);
  const modelLimit = modelMatch ? parseUsageWindow(modelMatch[2], now) : undefined;
  return {
    fiveHour: parseUsageWindow(sessionMatch?.[1] ?? '', now),
    weekly: weeklyMatches.toReversed().map((match) => parseUsageWindow(match[1], now)).find(Boolean),
    modelWeekly: modelLimit && modelMatch ? { ...modelLimit, model: modelMatch[1].trim() } : undefined,
  };
}

/**
 * `/usage` is an interactive Claude Code command. Print mode (`claude -p '/usage'`) treats it as
 * prompt text and returns run statistics rather than quota data, so launch a short, isolated
 * pseudo-terminal session. It sends only `/usage`, never a model prompt.
 */
/** Parse Claude Code's current multiline interactive Usage screen. */
export function parseClaudeUsageScreen(screen: string, now = new Date()): ClaudeQuota {
  const text = stripTerminalControls(screen);
  // Take each window from the newest render that actually produced it, rather than anchoring the
  // whole parse to the last render alone. That anchoring loses a complete report whenever the final
  // redraw is garbled — routine on Windows conpty, where cursor-positioning updates drop characters
  // mid-line ("Current week (all models)" arriving as "wek (all models)", "42% used Resets Aug 16"
  // as "42Aug16"). The mangled text reads as a missing weekly window, which stalls the interactive
  // probe's "both windows parsed" finish check until it times out — 35s of waiting that ends by
  // discarding a perfectly good render sitting a few hundred bytes earlier in the same buffer, and
  // falling back to a transcript report that can be days old.
  const windows: UsageWindows = {};
  for (const render of screenRenders(text)) {
    const parsed = parseUsageWindows(render, now);
    windows.fiveHour ??= parsed.fiveHour;
    windows.weekly ??= parsed.weekly;
    windows.modelWeekly ??= parsed.modelWeekly;
    if (windows.fiveHour && windows.weekly && windows.modelWeekly) break;
  }
  // Screen-reader mode can redraw just the session's values without repeating
  // its header. Only session windows have a time-only reset; take its latest
  // complete percentage/reset pair from the captured stream.
  const sessionRedraws = [...text.matchAll(/\d{1,3}(?:\.\d{1,2})?%\s*used\s*Resets\s*\d{1,2}(?::\d{2})?\s*(?:am|pm)/gi)];
  const lastSessionRedraw = sessionRedraws.at(-1);
  if (windows.fiveHour && lastSessionRedraw) windows.fiveHour = parseUsageWindow(lastSessionRedraw[0], now) ?? windows.fiveHour;
  const hasQuotaReport = Boolean(windows.fiveHour || windows.weekly || windows.modelWeekly);
  const staleBanner = STALE_USAGE_BANNER.exec(text);
  const staleAgeMs = staleBanner ? staleBannerAgeMs(staleBanner[1], staleBanner[2]) : 0;
  const asOf = hasQuotaReport ? new Date(now.getTime() - staleAgeMs).toISOString() : undefined;
  return {
    fiveHour: windows.fiveHour,
    weekly: windows.weekly,
    modelWeekly: windows.modelWeekly,
    // Status is per-window, not per-report: whether *that window's own header* rendered at all,
    // not whether some other window (e.g. session) happened to parse. Otherwise a 5-hour reading
    // that lands fine would mark a weekly window that simply failed to capture this tick as an
    // explicit "unlimited" instead of "unknown" — see retainKnownClaudeQuota, which relies on this
    // distinction to know when it's safe to backfill from the last known-good weekly reading.
    // A header without its percentage and reset time is a partial terminal redraw, not proof that
    // Claude removed a limit. Reporting it as unlimited replaces a valid cached quota with a
    // misleading green label; retain the known reading until a complete screen arrives instead.
    fiveHourStatus: windows.fiveHour ? 'limited' : 'unknown',
    weeklyStatus: windows.weekly ? 'limited' : 'unknown',
    asOf,
  };
}

export type ClaudeProbeResult = ClaudeQuota & { loggedOut?: boolean };

const unknownQuota: ClaudeProbeResult = { fiveHourStatus: 'unknown', weeklyStatus: 'unknown' };
const PTY_WORKER_MS = 35_000;

/**
 * A native Windows ConPTY call itself can hang before returning to JavaScript.
 * Run the usage-only terminal outside the dashboard's event loop and enforce a
 * parent-side deadline. The isolated worker reports its captured quota before
 * attempting terminal cleanup, which can also block in buggy native versions.
 */
export async function claudeInteractiveUsageSnapshot(signal?: AbortSignal): Promise<ClaudeProbeResult> {
  if (signal?.aborted) return unknownQuota;
  if (process.platform !== 'win32') {
    return runClaudeUsagePty(randomUUID(), signal);
  }

  const sessionId = randomUUID();
  return new Promise<ClaudeProbeResult>((resolve) => {
    let child;
    try {
      child = spawn(process.execPath, ['--import', 'tsx', fileURLToPath(new URL('./claudeProbeWorker.ts', import.meta.url)), sessionId], {
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'], windowsHide: true,
      });
    } catch {
      resolve(unknownQuota);
      return;
    }
    let result: ClaudeProbeResult = unknownQuota;
    let settled = false;
    let cleanupTimer: NodeJS.Timeout | undefined;
    const finish = (stop: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      clearTimeout(cleanupTimer);
      signal?.removeEventListener('abort', abort);
      if (stop) {
        try { child.kill(); } catch { /* This worker already exited. */ }
      }
      // Target only this probe's explicit ID, including when the worker hung
      // before its own cleanup. Session folders/other transcripts stay intact.
      void cleanupProbeSession(claudeProjectsDir(), sessionId);
      resolve(result);
    };
    const abort = () => finish(true);
    const deadline = setTimeout(abort, PTY_WORKER_MS);
    child.once('message', (value: ClaudeProbeResult) => {
      result = value;
      // Give native terminal cleanup a short grace period after reporting.
      cleanupTimer = setTimeout(abort, 2_000);
    });
    child.once('error', () => finish(false));
    child.once('exit', () => finish(false));
    signal?.addEventListener('abort', abort, { once: true });
  });
}

/** Internal to the isolated Windows worker (direct on Unix). */
export async function runClaudeUsagePty(
  sessionId: string,
  signal?: AbortSignal,
  report?: (value: ClaudeProbeResult) => void,
): Promise<ClaudeProbeResult> {
  if (signal?.aborted) return unknownQuota;
  const projectsDir = claudeProjectsDir();
  try {
    // A mirror-only dashboard can start even when the optional native module is missing.
    const { spawn: spawnPty } = await import('node-pty');
    const { CLAUDE_CODE_OAUTH_TOKEN, ANTHROPIC_API_KEY, ...cleanEnv } = process.env;
    await ensurePtySpawnHelper();
    const executable = await resolveProbeExecutable('claude');
    const output = await new Promise<string>((resolve) => {
      const pty = spawnPty(executable, [...PROBE_ARGS, '--session-id', sessionId], {
        name: 'xterm-256color',
        cols: 160,
        rows: 48,
        cwd: process.cwd(),
        env: ptyProbeEnv(cleanEnv),
        // The OS ConPTY path can deadlock before spawn returns on Windows.
        // The bundled backend completed and produced actual quota in live checks.
        useConptyDll: process.platform === 'win32',
      });
      let terminal = '';
      let settled = false;
      let exited = false;
      // Buffer length at the moment `/usage` was written, or -1 before that's happened. Tracking an
      // offset rather than a boolean lets the echo check below look only at output produced *after*
      // our own keystrokes, never at some unrelated earlier mention of "/usage" already sitting in
      // the screen (a startup tip, say) — and, just as importantly, means the write only ever
      // happens once. An earlier version retried by sending Ctrl+U (clear line) plus a fresh
      // "/usage" whenever the echo hadn't shown up yet, trusting that Ctrl+U resets the whole input
      // line the way shell readline does. Claude Code's prompt is its own widget, not readline; if it
      // doesn't honor Ctrl+U that way, the retry's "/usage" lands *after* the first instead of
      // replacing it, submitting the literal text "/usage/usage" — the same failure mode already
      // hit and fixed on the Codex side (see NUDGE_QUIET_MS in codex.ts) by never re-sending until a
      // genuine quiet gap, rather than by trying to clear what was already typed. Simply waiting for
      // the one write we already made to echo — however many settle cycles that takes — sends the six
      // characters of "/usage" exactly once, so there's nothing left to duplicate.
      let writtenAt = -1;
      let submitted = false;
      let settleTimer: NodeJS.Timeout | undefined;
      const finish = (result?: string) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        clearTimeout(settleTimer);
        signal?.removeEventListener('abort', abort);
        const captured = result ?? terminal;
        report?.(isClaudeLoggedOut(captured) ? { ...unknownQuota, loggedOut: true } : parseClaudeUsageScreen(captured));
        // Killing a PTY whose process already exited is worse than a no-op on Windows: conpty's
        // kill forks a helper that calls AttachConsole on the dead pid, which throws
        // "AttachConsole failed" straight to stderr and leaves the conpty handle open for the
        // helper's full 5s timeout.
        if (!exited) {
          try {
            pty.kill();
          } catch {
            // The process may already have exited after rendering the Usage screen.
          }
        }
        resolve(captured);
      };
      // Resolve with whatever was captured rather than rejecting: a screen that rendered the 5-hour
      // window but never the weekly one still carries a real reading, and retainKnownClaudeQuota
      // backfills the rest from the last known-good report. Rejecting discarded both and left the
      // provider on a transcript report that can be days old — a timeout is a partial read, not
      // proof that nothing was read.
      const timeout = setTimeout(() => finish(), process.platform === 'win32' ? 30_000 : 35_000);
      const abort = () => finish();
      signal?.addEventListener('abort', abort, { once: true });
      // The CLI's own render pace (boot, the slash-command autocomplete, and the Usage screen
      // itself) varies with system load on a machine that's also running everything else this
      // dashboard polls — a fixed delay before typing or before Enter loses the race under load
      // (confirmed live: sometimes Enter fired before typing was registered, leaving the session
      // stuck on the autocomplete dropdown; sometimes the typed text never landed at all within
      // 35s). Acting only once the terminal has gone genuinely quiet — and verifying each step
      // actually landed before advancing — adapts to however slow this run happens to be instead of
      // guessing a fixed number that's sometimes wrong.
      const advance = () => {
        const text = stripTerminalControls(terminal);
        if (LOGGED_OUT_FOOTER.test(text)) {
          finish(terminal);
          return;
        }
        if (writtenAt === -1) {
          // The first quiet gap can come before the CLI has painted anything but terminal setup
          // codes. Typing then makes the slash-command list take the footer's place, so the "Not
          // logged in" line never reaches the stream at all. Wait for the first real paint.
          if (!/Claude Code v\d|Welcome (?:back|to Claude)/i.test(text)) return;
          writtenAt = text.length;
          pty.write('/usage');
          return;
        }
        if (!submitted) {
          if (!text.slice(writtenAt).includes('/usage')) return; // Not echoed yet — wait for the next settle.
          submitted = true;
          pty.write('\r');
          return;
        }
        // Re-arm on every chunk, not just ones that parse cleanly. The Usage screen redraws in
        // place as data streams in, and a redraw's header line can land in an earlier chunk than
        // its percentage line; checking only on successful parses left a stale timer free to fire
        // mid-redraw, capturing a header with no digits yet — which the parser reads as an
        // explicit "no limit" instead of "still rendering" (see parseClaudeUsageScreen/limitStatus).
        const quota = parseClaudeUsageScreen(terminal);
        if (quota.fiveHour && quota.weekly) finish(terminal);
      };
      pty.onData((chunk) => {
        terminal += chunk;
        clearTimeout(settleTimer);
        settleTimer = setTimeout(advance, submitted ? 1_500 : 500);
      });
      pty.onExit(() => {
        exited = true;
        // Claude can close immediately after the final screen paint. Use the bytes already
        // delivered rather than discarding a complete report solely because the PTY closed first.
        if (!settled) finish(terminal);
      });
    });
    if (isClaudeLoggedOut(output)) return { fiveHourStatus: 'unknown', weeklyStatus: 'unknown', loggedOut: true };
    return parseClaudeUsageScreen(output);
  } catch {
    return { fiveHourStatus: 'unknown', weeklyStatus: 'unknown' };
  } finally {
    // The probe's `/usage` run leaves a real session transcript in ~/.claude/projects, same as any
    // interactive session — without this, every 15-minute poll leaves one behind permanently, which
    // is what actually floods the session list (see cleanupProbeSession in shared.ts).
    await cleanupProbeSession(projectsDir, sessionId);
  }
}

export function claudeNextRefreshMs(data: UsageSnapshot | undefined, refreshMs: number, now = Date.now()): number {
  const knownResets = [data?.fiveHour, data?.weekly, data?.modelWeekly]
    .filter((window): window is NonNullable<typeof window> => Boolean(window))
    .map((window) => Date.parse(window.resetsAt) - now)
    .filter((delay) => Number.isFinite(delay) && delay > 0);
  // A reported reset can roll over even at 0% usage. Read just after the
  // nearest known future reset; expired reports fall back to the normal cadence
  // rather than causing a tight retry loop. This is the existing /usage probe.
  return knownResets.length > 0 ? Math.min(refreshMs, Math.min(...knownResets) + 5_000) : refreshMs;
}

export function createClaudeUsageProvider(
  refreshMs: number,
  history: UsageHistoryStore,
  reads: {
    quota?: (signal: AbortSignal) => Promise<ClaudeProbeResult>;
    tokens?: (signal: AbortSignal) => Promise<ClaudeTokenTotals | undefined>;
  } = {},
): Provider<AiUsageToolData> {
  let rememberedQuota: ClaudeQuota | undefined;
  let loadedRememberedQuota = false;
  const rememberedHistory: { points: UsageHistoryPoint[] } = { points: [] };
  let lastSnapshot: ProviderSnapshot<AiUsageToolData> | undefined;
  let consecutiveMisses = 0;

  const loadRememberedQuota = async (): Promise<ClaudeQuota | undefined> => {
    if (loadedRememberedQuota) return rememberedQuota;
    loadedRememberedQuota = true;
    try {
      const snapshot = await loadUsageSnapshot(history, 'ai-usage-claude');
      if (snapshot?.asOf && (snapshot.fiveHour || snapshot.weekly || snapshot.modelWeekly)) {
        rememberedQuota = {
          fiveHour: snapshot.fiveHour,
          weekly: snapshot.weekly,
          modelWeekly: snapshot.modelWeekly,
          fiveHourStatus: snapshot.fiveHourStatus ?? (snapshot.fiveHour ? 'limited' : 'unknown'),
          weeklyStatus: snapshot.weeklyStatus ?? (snapshot.weekly ? 'limited' : 'unknown'),
          asOf: snapshot.asOf,
        };
      }
    } catch {
      // A history lookup must not turn a usable token-total snapshot into a provider failure.
    }
    return rememberedQuota;
  };

  const readSnapshot = async (signal: AbortSignal): Promise<ProviderSnapshot<AiUsageToolData>> => {
    const [observedQuota, previousQuota] = await Promise.all([
      (reads.quota ?? claudeInteractiveUsageSnapshot)(signal),
      rememberedQuota ?? loadRememberedQuota(),
    ]);
    if (observedQuota.loggedOut) throw new ProviderAuthError('Claude CLI is logged out');
    const quota = retainKnownClaudeQuota(observedQuota, previousQuota);
    if (observedQuota.asOf) rememberedQuota = quota;

    // Neither reading gigabytes of local transcripts nor computing token totals
    // is necessary when the account itself supplies both authoritative limits.
    // When a fallback is actually useful, bound it to two seconds — the PTY
    // probe has already consumed as much as 35s of the 40s provider budget.
    let tokenTotals: ClaudeTokenTotals | undefined;
    if ((!quota.fiveHour || !quota.weekly) && !signal.aborted) {
      const fallbackSignal = AbortSignal.any([signal, AbortSignal.timeout(2_000)]);
      tokenTotals = await (reads.tokens ?? ((s) => claudeTokenTotals(claudeProjectsDir(), s)))(fallbackSignal);
    }
    const snapshot: UsageSnapshot = {
      available: Boolean(quota.asOf || tokenTotals?.fiveHour || tokenTotals?.weekly),
      fiveHour: quota.fiveHour,
      weekly: quota.weekly,
      modelWeekly: quota.modelWeekly,
      fiveHourStatus: quota.fiveHourStatus,
      weeklyStatus: quota.weeklyStatus,
      tokens: tokenTotals,
      asOf: quota.asOf,
    };

    // An unanswered /usage, an older report, or an explicitly rate-limited
    // report is not a new account observation. Keep the last actual time and
    // mark it stale rather than giving a cached quota a new fetchedAt.
    const observationTime = quota.asOf ? Date.parse(quota.asOf) : NaN;
    const observedTime = observedQuota.asOf ? Date.parse(observedQuota.asOf) : NaN;
    const stale = Number.isFinite(observationTime)
      && (!Number.isFinite(observedTime) || observedTime < observationTime || Date.now() - observedTime > 30_000);
    consecutiveMisses = stale || !Number.isFinite(observedTime) ? consecutiveMisses + 1 : 0;
    lastSnapshot = {
      data: { ...snapshot, history: recordHistorySafely(history, 'ai-usage-claude', snapshot, rememberedHistory) },
      fetchedAt: Number.isFinite(observationTime) ? new Date(observationTime) : new Date(),
      status: stale ? 'stale' : 'ready',
    };
    return lastSnapshot;
  };

  return {
    id: 'ai-usage-claude',
    schema: aiUsageToolSchema,
    refreshMs,
    timeoutMs: 40_000,
    isConfigured: () => true,
    fetch: async (signal) => (await readSnapshot(signal)).data,
    fetchSnapshot: (signal, force) => {
      // Reuse a successful account read from the past minute. Manual presses
      // arriving after a periodic read must not cause duplicate CLI requests.
      if (force && lastSnapshot?.status === 'ready' && lastSnapshot.data.asOf
        && Date.now() - Date.parse(lastSnapshot.data.asOf) < 60_000) return Promise.resolve(lastSnapshot);
      return readSnapshot(signal);
    },
    nextRefreshMs: (data) => Math.min(claudeNextRefreshMs(data, refreshMs),
      consecutiveMisses > 0 ? Math.min(refreshMs, 120_000 * 2 ** Math.min(consecutiveMisses - 1, 3)) : refreshMs),
  };
}
