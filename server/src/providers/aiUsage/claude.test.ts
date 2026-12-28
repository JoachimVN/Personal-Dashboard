import { describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { UsageHistoryStore } from '../../usageHistory.js';
import {
  claudeNextRefreshMs,
  claudeTokenTotals,
  createClaudeUsageProvider,
  isClaudeLoggedOut,
  parseClaudeUsageScreen,
  retainKnownClaudeQuota,
  type ClaudeQuota,
} from './claude.js';

const knownQuota: ClaudeQuota = {
  fiveHour: { usedPercent: 100, resetsAt: '2026-07-17T05:00:00.000Z' },
  weekly: { usedPercent: 42, resetsAt: '2026-07-20T05:00:00.000Z' },
  fiveHourStatus: 'limited',
  weeklyStatus: 'limited',
  asOf: '2026-07-17T00:00:00.000Z',
};

describe('retainKnownClaudeQuota', () => {
  const beforeBothReset = Date.parse('2026-07-17T02:00:00.000Z');
  const afterBothReset = Date.parse('2026-07-21T00:00:00.000Z');

  it('does not replace a newer live reading with an older timestamped observation', () => {
    const old = { ...knownQuota, asOf: '2026-07-12T00:00:00.000Z', weekly: { ...knownQuota.weekly!, usedPercent: 77 } };
    expect(retainKnownClaudeQuota(old, knownQuota, beforeBothReset)).toEqual(knownQuota);
  });

  it('keeps the last quota report when Claude only returns run statistics at the cap', () => {
    expect(retainKnownClaudeQuota({ fiveHourStatus: 'unknown', weeklyStatus: 'unknown' }, knownQuota, beforeBothReset))
      .toEqual(knownQuota);
  });

  it('backfills a window that failed to capture this tick even though another window in the same live report parsed fine', () => {
    // Real bug: the 5-hour block captured cleanly (asOf gets stamped) but the weekly block's header
    // never rendered in the PTY capture that tick, so its status is 'unknown', not 'unlimited'.
    // A whole-report gate on live.asOf would discard the still-valid weekly reading here.
    const live: ClaudeQuota = {
      fiveHour: { usedPercent: 71, resetsAt: '2026-07-17T05:00:00.000Z' },
      fiveHourStatus: 'limited',
      weeklyStatus: 'unknown',
      asOf: '2026-07-17T01:00:00.000Z',
    };

    expect(retainKnownClaudeQuota(live, knownQuota, beforeBothReset)).toEqual({
      fiveHour: live.fiveHour,
      weekly: knownQuota.weekly,
      modelWeekly: undefined,
      fiveHourStatus: 'limited',
      weeklyStatus: 'limited',
      asOf: live.asOf,
    });
  });

  it('uses a new explicit no-limits report instead of stale quota data', () => {
    const unlimited: ClaudeQuota = {
      fiveHourStatus: 'unlimited',
      weeklyStatus: 'unlimited',
      asOf: '2026-07-17T01:00:00.000Z',
    };

    expect(retainKnownClaudeQuota(unlimited, knownQuota, beforeBothReset)).toEqual(unlimited);
  });

  it('retains actual old reset timestamps if the new quota probe was incomplete', () => {
    const live: ClaudeQuota = { fiveHourStatus: 'unknown', weeklyStatus: 'unknown' };

    // Both knownQuota windows (fiveHour resets 07-17T05:00, weekly resets 07-20T05:00) are behind us.
    const result = retainKnownClaudeQuota(live, knownQuota, afterBothReset);

    expect(result.fiveHour).toEqual(knownQuota.fiveHour);
    expect(result.weekly).toEqual(knownQuota.weekly);
    expect(result.fiveHourStatus).toBe('limited');
    expect(result.weeklyStatus).toBe('limited');
    expect(result.asOf).toBe(knownQuota.asOf);
  });

  it('keeps both actual deadlines rather than synthesizing a reset for an expired window', () => {
    const live: ClaudeQuota = { fiveHourStatus: 'unknown', weeklyStatus: 'unknown' };
    // Between the two resetsAt values: fiveHour (07-17T05:00) has passed, weekly (07-20T05:00) hasn't.
    const between = Date.parse('2026-07-18T00:00:00.000Z');

    const result = retainKnownClaudeQuota(live, knownQuota, between);

    expect(result.fiveHour).toEqual(knownQuota.fiveHour);
    expect(result.weekly).toEqual(knownQuota.weekly);
    expect(result.modelWeekly).toBeUndefined();
    expect(result.fiveHourStatus).toBe('limited');
    expect(result.weeklyStatus).toBe('limited');
    expect(result.asOf).toBe(knownQuota.asOf);
  });
});

describe('isClaudeLoggedOut', () => {
  it('recognizes the expired-login footer, including the compact conpty capture', () => {
    // Captured from Claude Code v2.1.289 with an expired refresh token.
    expect(isClaudeLoggedOut('⏵⏵automodeon (shift+tabtocycle)·←foragentsNotloggedin·Run/login')).toBe(true);
    expect(isClaudeLoggedOut('\u001B[2mNot logged in · Run /login\u001B[22m')).toBe(true);
  });

  it('does not flag a signed-in Usage screen', () => {
    expect(isClaudeLoggedOut(`⏵⏵ auto mode on (shift+tab to cycle)
      Current session
      ████████████████                                  32% used
      Resets 2:50am (Europe/Oslo)`)).toBe(false);
  });
});

describe('parseClaudeUsageScreen', () => {
  it('uses the final screen-reader redraw even when the session header is not repeated', () => {
    const quota = parseClaudeUsageScreen(`Current session
47% 47% used
Resets 3pm (Europe/Oslo)
Current week (all models)
27% 27% used
Resets Oct 18, 12am (Europe/Oslo)
What's contributing to your limits usage?
Refreshing…
48% 48% used
Resets 3pm (Europe/Oslo)
Current week (all models)
28% 28% used
Resets Oct 18, 12am (Europe/Oslo)
What's contributing to your limits usage?`, new Date(2026, 9, 11, 14, 0));
    expect(quota.fiveHour?.usedPercent).toBe(48);
    expect(quota.weekly?.usedPercent).toBe(28);
  });
  it('reads the multiline interactive Usage screen rather than the print-mode statistics', () => {
    const now = new Date(2026, 6, 17, 13, 0);
    const quota = parseClaudeUsageScreen(`
      \u001B[2JCurrent session
      ███████████████████████████████████▌               71% used
      Resets 5:20pm (Europe/Oslo)

      Current week (all models)
      ███████████████▌                                   31% used
      Resets Jul 19 at 12am (Europe/Oslo)
    `, now);

    expect(quota.fiveHour).toEqual({ usedPercent: 71, resetsAt: new Date(2026, 6, 17, 17, 20).toISOString() });
    expect(quota.weekly).toEqual({ usedPercent: 31, resetsAt: new Date(2026, 6, 19, 0, 0).toISOString() });
    expect(quota.fiveHourStatus).toBe('limited');
    expect(quota.weeklyStatus).toBe('limited');
  });

  it('handles terminal cursor captures that collapse visual spaces', () => {
    const quota = parseClaudeUsageScreen(
      'Currentsession96%usedResets5:20pm(Europe/Oslo)Currentweek(allmodels)33%usedResetsJul19at12am(Europe/Oslo)',
      new Date(2026, 6, 17, 13, 0),
    );

    expect(quota.fiveHour?.usedPercent).toBe(96);
    expect(quota.weekly?.usedPercent).toBe(33);
  });

  it('reads the final redraw instead of an earlier approximate one still sitting in the captured stream', () => {
    // The interactive screen redraws in place — an approximate render first, then a corrected one
    // once local sessions finish scanning for the per-model breakdown. The PTY capture is
    // append-only, so both renders are present in the buffer; the earlier one must be ignored.
    const now = new Date(2026, 6, 17, 13, 0);
    const quota = parseClaudeUsageScreen(
      `
      Current session
      5% used
      Resets 5:59am (Europe/Oslo)

      Current week (all models)
      40% used
      Resets Jul 18 at 11:59pm (Europe/Oslo)

      Current week (Fable)
      12% used
      Resets Jul 18 at 11:59pm (Europe/Oslo)

      Refreshing…

      Current session
      7% used
      Resets 5:59am (Europe/Oslo)

      Current week (all models)
      41% used
      Resets Jul 18 at 11:59pm (Europe/Oslo)

      Current week (Fable)
      12% used
      Resets Jul 18 at 11:59pm (Europe/Oslo)
    `,
      now,
    );

    expect(quota.fiveHour?.usedPercent).toBe(7);
    expect(quota.weekly?.usedPercent).toBe(41);
    expect(quota.modelWeekly).toMatchObject({ model: 'Fable', usedPercent: 12 });
  });

  it('continues to read older transcript reports with dated session resets', () => {
    const quota = parseClaudeUsageScreen(
      'Current session: 80% used · resets Jul 13 at 2am (Europe/Oslo)\nCurrent week (all models): 13% used · resets Jul 19 at 12am (Europe/Oslo)\nCurrent week (Fable): 9% used · resets Jul 19 at 12am (Europe/Oslo)',
      new Date(2026, 6, 12, 22, 0),
    );

    expect(quota.fiveHour?.usedPercent).toBe(80);
    expect(quota.weekly?.usedPercent).toBe(13);
    expect(quota.modelWeekly).toMatchObject({ model: 'Fable', usedPercent: 9 });
  });

  it('reports weekly as unknown, not unlimited, when its header never rendered this capture', () => {
    // A 5-hour-only capture (weekly section missing entirely, e.g. a truncated/early PTY read)
    // must not be conflated with Claude explicitly reporting no weekly cap.
    const quota = parseClaudeUsageScreen(
      `Current session
      71% used
      Resets 5:20pm (Europe/Oslo)`,
      new Date(2026, 6, 17, 13, 0),
    );

    expect(quota.fiveHourStatus).toBe('limited');
    expect(quota.weekly).toBeUndefined();
    expect(quota.weeklyStatus).toBe('unknown');
  });

  it('falls back to an earlier complete redraw when the final one has headers but no values yet', () => {
    // The interactive screen redraws in place as data streams in, so a capture cut off right after
    // a fresh redraw's headers land — but before their percentage/reset lines do — leaves bare
    // headers as the last render. Those headers are not a report: reading only them would make both
    // windows look like an explicit "no limit". The complete render earlier in the same buffer is
    // seconds old and real, so it wins over reporting nothing.
    const quota = parseClaudeUsageScreen(
      `Current session
      5% used
      Resets 11pm (Europe/Oslo)

      Current week (all models)
      11% used
      Resets Jul 26 at 12am (Europe/Oslo)

      Refreshing…

      Current session
      Current week (all models)`,
      new Date(2026, 6, 21, 16, 26),
    );

    expect(quota.fiveHour?.usedPercent).toBe(5);
    expect(quota.weekly?.usedPercent).toBe(11);
    expect(quota.fiveHourStatus).toBe('limited');
    expect(quota.weeklyStatus).toBe('limited');
  });

  it('recovers the weekly window when the final Windows conpty redraw drops characters mid-line', () => {
    // Captured live on Windows: the closing redraw lost enough characters that "Current week (all
    // models)" arrived as "wek (all models)" and "42% used Resets Aug 16" as "42Aug16". Reading only
    // that render leaves weekly unparsed, which stalls the interactive probe's "both windows parsed"
    // check for its full 35s timeout and then serves a days-old transcript instead — the actual
    // cause of both AI usage widgets sitting on "as of 2 d ago" while refresh appeared to do nothing.
    const quota = parseClaudeUsageScreen(
      'Current session█████▌11%usedResets 7pm (Europe/Oslo)Current week (all models)█████████████████████42%used Resets Aug 16, 12am (Europe/Oslo)'
      + " +50% weekly limits promo through Aug 19What's contributing to your limits usage?"
      + 'Current session█████▌ 11%usedResets7pm(Europe/Oslo)wek (all models)████████████████42Aug16, 12am (Europe/Oslo)',
      new Date(2026, 7, 14, 14, 27),
    );

    expect(quota.fiveHour?.usedPercent).toBe(11);
    expect(quota.weekly).toEqual({ usedPercent: 42, resetsAt: new Date(2026, 7, 16, 0, 0).toISOString() });
    expect(quota.weeklyStatus).toBe('limited');
  });

  it('parses the current Usage screen layout', () => {
    const quota = parseClaudeUsageScreen(
      `Settings  Status   Config   Usage   Stats

      Session

      Current session
      ████████████▌                                      25% used
      Resets 2:29am (Europe/Oslo)

      Current week (all models)
      ██████████████████████████████████████▌            77% used
      Resets Jul 25 at 11:59pm (Europe/Oslo)`,
      new Date(2026, 6, 24, 0, 30),
    );

    expect(quota.fiveHour?.usedPercent).toBe(25);
    expect(quota.weekly?.usedPercent).toBe(77);
    expect(quota.fiveHourStatus).toBe('limited');
    expect(quota.weeklyStatus).toBe('limited');
  });

  it('parses the newer comma-separated weekly reset format ("Aug 16, 12am")', () => {
    // Current Claude renders the weekly reset as "Resets Aug 16, 12am" (comma, no "at") while the
    // 5-hour window stays "Resets 4pm". The older "Aug 16 at 12am" form must keep working too. A
    // weekly window that fails to parse here stalls the interactive probe's "both windows parsed"
    // finish check until it times out and discards an otherwise-complete screen.
    const quota = parseClaudeUsageScreen(
      `Current session
      ██████████████████████44% used
      Resets 4pm (Europe/Oslo)

      Current week (all models)
      ███6% used
      Resets Aug 16, 12am (Europe/Oslo)`,
      new Date(2026, 7, 10, 12, 0),
    );

    expect(quota.fiveHour?.usedPercent).toBe(44);
    expect(quota.weekly).toEqual({ usedPercent: 6, resetsAt: new Date(2026, 7, 16, 0, 0).toISOString() });
    expect(quota.weeklyStatus).toBe('limited');
  });

  it('reads the explicit next year and percentage in the new holiday quota panel', () => {
    const quota = parseClaudeUsageScreen(
      `Current session
      46% used
      Resets 1am (Europe/Oslo)
      Current week (all models) • 2x
      11% used
      Resets Jan 2, 2027, 11pm (Europe/Oslo) • day 3 of 7
      Up to 2x usage until Jan 3, 4pm PT
      What's contributing to your usage`,
      new Date(2026, 11, 29, 0, 12),
    );
    expect(quota.fiveHour?.usedPercent).toBe(46);
    expect(quota.weekly).toEqual({ usedPercent: 11, resetsAt: new Date(2027, 0, 2, 23).toISOString() });
  });

  it('backdates asOf when the screen reports rate-limited last-known usage instead of a live read', () => {
    const now = new Date(2026, 6, 17, 18, 0);
    const quota = parseClaudeUsageScreen(
      `Current session
      0% used
      Resets 11:59pm (Europe/Oslo)

      Current week (all models)
      35% used
      Resets Jul 18 at 11:59pm (Europe/Oslo)

      Showing last-known usage as of 50m ago (rate limited — try again in a moment)`,
      now,
    );

    expect(quota.fiveHour?.usedPercent).toBe(0);
    expect(quota.asOf).toBe(new Date(2026, 6, 17, 17, 10).toISOString());
  });

  it('reads a same-day five-hour reset that is a few minutes stale as still today, not tomorrow', () => {
    // Regression: a probe capturing a slightly-stale render (the screen said "Resets 2:10pm" but
    // by the time it was read it was already 2:15pm) used to be read as "must mean tomorrow",
    // overshooting the real deadline by very close to a full day. The next on-time reset then
    // looked like it had happened "23 hours early" purely from our own bad estimate — confirmed
    // live in production history (5 of 7 "early" five-hour resets over three weeks clustered at
    // 1400-1430 minutes early, i.e. almost exactly one day). A five-hour deadline can never
    // legitimately be a day away, so a same-day reading that's merely minutes in the past must stay
    // today — it gets corrected by the very next successful poll instead of compounding for a day.
    const quota = parseClaudeUsageScreen(
      `Current session
      73% used
      Resets 2:10pm (Europe/Oslo)`,
      new Date(2026, 6, 17, 14, 15),
    );

    expect(quota.fiveHour).toEqual({ usedPercent: 73, resetsAt: new Date(2026, 6, 17, 14, 10).toISOString() });
  });

  it('still rolls a five-hour reset to tomorrow when that is the only reading within reach', () => {
    // The legitimate case this guards: reading just after midnight against a window that started
    // late the previous evening, where "today" at that clock time is many hours gone but "tomorrow"
    // is only minutes away.
    const quota = parseClaudeUsageScreen(
      `Current session
      90% used
      Resets 12:05am (Europe/Oslo)`,
      new Date(2026, 6, 17, 23, 55),
    );

    expect(quota.fiveHour).toEqual({ usedPercent: 90, resetsAt: new Date(2026, 6, 18, 0, 5).toISOString() });
  });
});

describe('claudeNextRefreshMs', () => {
  it('keeps polling at the normal cadence when both windows are capped', () => {
    const now = Date.parse('2026-07-17T12:00:00.000Z');
    const refreshMs = claudeNextRefreshMs({
      available: true,
      fiveHour: { usedPercent: 100, resetsAt: '2026-07-17T15:20:00.000Z' },
      weekly: { usedPercent: 100, resetsAt: '2026-07-19T00:00:00.000Z' },
      fiveHourStatus: 'limited',
      weeklyStatus: 'limited',
      asOf: new Date(now).toISOString(),
    }, 15 * 60_000, now);

    expect(refreshMs).toBe(15 * 60_000);
  });

  it('checks after a known uncapped reset and does not retry an elapsed timestamp repeatedly', () => {
    const now = Date.parse('2026-07-17T12:00:00.000Z');
    const quota = { available: true, fiveHourStatus: 'limited', weeklyStatus: 'limited',
      fiveHour: { usedPercent: 0, resetsAt: '2026-07-17T12:01:00.000Z' },
      weekly: { usedPercent: 15, resetsAt: '2026-07-19T00:00:00.000Z' } } as const;
    expect(claudeNextRefreshMs(quota, 900_000, now)).toBe(65_000);
    expect(claudeNextRefreshMs(quota, 900_000, now + 70_000)).toBe(900_000);
  });

  it('checks just after the nearest capped reset if it is sooner than the regular poll', () => {
    const now = Date.parse('2026-07-17T12:00:00.000Z');
    expect(claudeNextRefreshMs({ available: true, fiveHourStatus: 'limited', weeklyStatus: 'limited',
      fiveHour: { usedPercent: 100, resetsAt: '2026-07-17T12:01:00.000Z' },
      weekly: { usedPercent: 100, resetsAt: '2026-07-19T00:00:00.000Z' },
    }, 900_000, now)).toBe(65_000);
  });
});


describe('Claude quota provider', () => {
  const historyFor = (snapshot?: ClaudeQuota) => ({
    getSnapshot: vi.fn(async () => snapshot),
    record: vi.fn(async () => []),
  }) as unknown as UsageHistoryStore;

  it('does not scan local transcripts when authoritative account limits were captured', async () => {
    const asOf = new Date().toISOString();
    const tokens = vi.fn(async () => { throw new Error('token scan should never run'); });
    const quota = vi.fn(async () => ({ ...knownQuota, asOf }));
    const provider = createClaudeUsageProvider(900_000, historyFor(), { quota, tokens });
    const observation = await provider.fetchSnapshot!(new AbortController().signal);

    expect(tokens).not.toHaveBeenCalled();
    expect(quota).toHaveBeenCalledOnce();
    expect(observation.status).toBe('ready');
    expect(observation.fetchedAt.toISOString()).toBe(asOf);
    expect(observation.data.fiveHour).toEqual(knownQuota.fiveHour);
    expect(observation.data.weekly).toEqual(knownQuota.weekly);
    const duplicate = await provider.fetchSnapshot!(new AbortController().signal, true);
    expect(duplicate.fetchedAt.toISOString()).toBe(asOf);
    expect(quota).toHaveBeenCalledOnce();
  });

  it('retains the original actual observation time and stale status after a missed quota read', async () => {
    const tokens = vi.fn();
    const provider = createClaudeUsageProvider(900_000, historyFor(knownQuota), {
      quota: async () => ({ fiveHourStatus: 'unknown', weeklyStatus: 'unknown' }),
      tokens,
    });
    const observation = await provider.fetchSnapshot!(new AbortController().signal);

    expect(tokens).not.toHaveBeenCalled();
    expect(observation.status).toBe('stale');
    expect(observation.fetchedAt.toISOString()).toBe(knownQuota.asOf);
    expect(observation.data.asOf).toBe(knownQuota.asOf);
    expect(provider.nextRefreshMs!(observation.data)).toBeLessThanOrEqual(120_000);
    const second = await provider.fetchSnapshot!(new AbortController().signal, true);
    expect(second.status).toBe('stale');
    expect(provider.nextRefreshMs!(second.data)).toBeLessThanOrEqual(240_000);
  });

  it('does not invent a token total when the bounded fallback cannot finish', async () => {
    const tokens = vi.fn(async () => undefined);
    const provider = createClaudeUsageProvider(900_000, historyFor(), {
      quota: async () => ({ fiveHourStatus: 'unknown', weeklyStatus: 'unknown' }),
      tokens,
    });
    const observation = await provider.fetchSnapshot!(new AbortController().signal);

    expect(tokens).toHaveBeenCalledOnce();
    expect(observation.data.available).toBe(false);
    expect(observation.data.tokens).toBeUndefined();
    expect(observation.data.asOf).toBeUndefined();
  });

  it('counts only assistant usage from streamed local JSONL and omits aborted totals', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'claude-token-test-'));
    const now = Date.now();
    const entry = (age: number, input: number) => ({ type: 'assistant',
      timestamp: new Date(now - age).toISOString(), message: { usage: { input_tokens: input, output_tokens: 2,
        cache_read_input_tokens: 3 } } });
    try {
      await writeFile(path.join(directory, 'test.jsonl'), [
        entry(60_000, 10), entry(6 * 60 * 60_000, 15), entry(8 * 24 * 60 * 60_000, 50),
        { type: 'user', message: { content: 'not usage' } },
      ].map((line) => JSON.stringify(line)).join('\n'));
      expect(await claudeTokenTotals(directory, undefined, now)).toEqual({ fiveHour: 15, weekly: 35 });
      const controller = new AbortController();
      controller.abort();
      expect(await claudeTokenTotals(directory, controller.signal, now)).toBeUndefined();
    } finally {
      await rm(directory, { force: true, recursive: true });
    }
  });
});
