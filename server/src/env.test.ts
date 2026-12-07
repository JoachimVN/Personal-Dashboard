import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseSteam, parseValorant, parseValorantAlt } from './env.js';

describe('parseSteam', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each([
    ['neither credential is set', '', ''],
    ['only the API key is set', 'test-key', ''],
    ['only the SteamID is set', '', '76561198000000000'],
    ['STEAM_ID is not a 17-digit numeric SteamID64', 'test-key', 'not-a-steam-id'],
    ['STEAM_ID has the wrong digit count', 'test-key', '123456789'],
  ])('is undefined when %s', (_description, apiKey, steamId) => {
    vi.stubEnv('STEAM_API_KEY', apiKey);
    vi.stubEnv('STEAM_ID', steamId);
    expect(parseSteam()).toBeUndefined();
  });

  it('returns credentials when both are set and STEAM_ID is a valid SteamID64', () => {
    vi.stubEnv('STEAM_API_KEY', 'test-key');
    vi.stubEnv('STEAM_ID', '76561198000000000');
    expect(parseSteam()).toEqual({ apiKey: 'test-key', steamId: '76561198000000000' });
  });
});

describe('parseValorantAlt', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('reads the alt Riot ID with the shared HenrikDev key and region', () => {
    vi.stubEnv('HENRIKDEV_API_KEY', 'test-key');
    vi.stubEnv('RIOT_ID', '');
    vi.stubEnv('ALT_RIOT_ID', 'Alt Name#EUW');
    vi.stubEnv('RIOT_REGION', 'ap');
    expect(parseValorantAlt()).toEqual({ apiKey: 'test-key', name: 'Alt Name', tag: 'EUW', region: 'ap' });
    // The main account stays independent of the alt.
    expect(parseValorant()).toBeUndefined();
  });

  it('defaults the region to eu', () => {
    vi.stubEnv('HENRIKDEV_API_KEY', 'test-key');
    vi.stubEnv('ALT_RIOT_ID', 'Alt#1234');
    vi.stubEnv('RIOT_REGION', '');
    expect(parseValorantAlt()?.region).toBe('eu');
  });

  it.each([
    ['no API key is set', '', 'Alt#1234'],
    ['ALT_RIOT_ID is unset', 'test-key', ''],
    ['the tag is missing', 'test-key', 'Alt'],
    ['the name is missing', 'test-key', '#1234'],
    ['there is more than one #', 'test-key', 'Alt#12#34'],
  ])('is undefined when %s', (_description, apiKey, altRiotId) => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.stubEnv('HENRIKDEV_API_KEY', apiKey);
    vi.stubEnv('ALT_RIOT_ID', altRiotId);
    expect(parseValorantAlt()).toBeUndefined();
  });
});
