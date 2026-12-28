import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CLASH_ROYALE_APP_ICON_URL, clashRoyaleBattleIcon, clashRoyaleLeagueArt } from '../../client/src/lib/clashRoyale';

describe('Clash Royale ranked emblems', () => {
  it('ships ten distinct valid PNG files under the client public base path', () => {
    const hashes = new Set<string>();
    for (let league = 1; league <= 10; league++) {
      const relative = `clash-royale/leagues/league-${league}.png`;
      expect(clashRoyaleLeagueArt(league)).toBe(`${import.meta.env.BASE_URL}${relative}`);
      const data = readFileSync(new URL(`../../client/public/${relative}`, import.meta.url));
      expect(data.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
      hashes.add(createHash('sha256').update(data).digest('hex'));
    }
    expect(hashes.size).toBe(10);
    for (const n of [0, 11, -1, NaN, 4.5]) expect(clashRoyaleLeagueArt(n)).toBeUndefined();
  });

  it('uses the actual historic ranked battle and never guesses its league', () => {
    const battle = { type: 'pathOfLegend', modeName: 'Ranked1v1_NewArena' };
    expect(clashRoyaleBattleIcon({ ...battle, pathOfLegendsLeagueNumber: 6 })).toEqual({
      src: clashRoyaleLeagueArt(9), label: 'Royal Champion',
    });
    expect(clashRoyaleBattleIcon(battle)).toEqual({
      src: CLASH_ROYALE_APP_ICON_URL, label: 'Path of Legends', isAppIcon: true,
    });
  });
});
