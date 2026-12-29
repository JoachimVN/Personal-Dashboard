import 'dotenv/config';
import { createHmac } from 'node:crypto';

export interface ServerEnv {
  port: number;
  host: string;
  timezone: string;
  isProduction: boolean;
  /** Required: all persistent dashboard state is shared through Railway Postgres. */
  databaseUrl: string;
  weather?: { lat: number; lon: number };
  github?: { token: string; username: string };
  githubIssuesToken?: string;
  icloud?: { username: string; password: string };
  calendarIcsFeeds: { name: string; url: string }[];
  google?: { clientId: string; clientSecret: string };
  spotify?: { clientId: string; clientSecret: string };
  hue?: { clientId: string; clientSecret: string };
  steam?: { apiKey: string; steamId: string };
  clashRoyale?: { apiKey: string; playerTag: string };
  clashOfClans?: { apiKey: string; playerTag: string };
  roblox?: { idOrUsername: string; robloSecurity?: string };
  valorant?: { apiKey: string; name: string; tag: string; region: string };
  /** A second Riot account, read with the same HenrikDev key and region as the main one. */
  valorantAlt?: { apiKey: string; name: string; tag: string; region: string };
  sonarCloud?: { token: string; orgKey: string };
  dashboardPush?: { url: string; secret: string };
  /** How to reach the Raspberry Pi's `pc` CLI for the PC power card (see providers/pcControl.ts). */
  pcControl?: { kind: 'ssh'; host: string } | { kind: 'local'; command: string };
  /** Strictly opt-in, Pi-local owner-only Auto Resume management via private Tailscale Serve. */
  codexRecovery?: { ownerLogin: string; serveHost: string; earlyRecheck: boolean };
  palworldControl?: ServerEnv['pcControl'];
  palworldControlScript?: string;
}

/** PC_CONTROL_COMMAND (the dashboard runs on the Pi) wins over PC_CONTROL_SSH_HOST (it doesn't). */
export function parsePcControl(): ServerEnv['pcControl'] {
  return parseControlTarget('PC_CONTROL_COMMAND', 'PC_CONTROL_SSH_HOST');
}

export function parseCodexRecovery(host: string, pc: ServerEnv['pcControl']): ServerEnv['codexRecovery'] {
  const ownerLogin = process.env.CODEX_RECOVERY_OWNER_LOGIN?.trim();
  const serveHost = process.env.CODEX_RECOVERY_SERVE_HOST?.trim();
  if (!ownerLogin || !serveHost || !/^[a-z0-9.-]+\.ts\.net$/i.test(serveHost) ||
    pc?.kind !== 'local' || !['127.0.0.1', '::1'].includes(host) ||
    process.platform !== 'linux') return undefined;
  return { ownerLogin, serveHost, earlyRecheck: process.env.CODEX_RECOVERY_EARLY_RECHECK === '1' };
}

function parseControlTarget(commandVariable: string, hostVariable: string): ServerEnv['pcControl'] {
  const command = process.env[commandVariable]?.trim();
  if (command) return { kind: 'local', command };
  const host = process.env[hostVariable]?.trim();
  if (!host) return undefined;
  // It is passed to ssh as an argument: a leading "-" would be read as an option instead.
  if (host.startsWith('-') || /\s/.test(host)) {
    console.warn(`⚠️  ${hostVariable} must be an SSH host or alias.`);
    return undefined;
  }
  return { kind: 'ssh', host };
}

/**
 * Public or tokenised calendar subscriptions do not always appear in iCloud's
 * CalDAV collection list, so keep their URLs in the ignored environment file.
 */
export function parseCalendarIcsFeeds(raw = process.env.CALENDAR_ICS_FEEDS): ServerEnv['calendarIcsFeeds'] {
  if (!raw) return [];
  try {
    const entries: unknown = JSON.parse(raw);
    if (!Array.isArray(entries)) throw new Error('must be a JSON array');
    return entries.flatMap((entry) => {
      if (!entry || typeof entry !== 'object') return [];
      const { name, url } = entry as { name?: unknown; url?: unknown };
      if (typeof name !== 'string' || !name.trim() || typeof url !== 'string') return [];
      try {
        if (new URL(url).protocol !== 'https:') return [];
      } catch {
        return [];
      }
      return [{ name: name.trim(), url }];
    });
  } catch {
    console.warn('⚠️  CALENDAR_ICS_FEEDS must be a JSON array of HTTPS calendar feeds — skipping.');
    return [];
  }
}

function parseWeather(): ServerEnv['weather'] {
  const lat = Number(process.env.WEATHER_LAT);
  const lon = Number(process.env.WEATHER_LON);
  if (!process.env.WEATHER_LAT || !process.env.WEATHER_LON) return undefined;
  if (Number.isNaN(lat) || Number.isNaN(lon)) {
    console.warn('⚠️  WEATHER_LAT/WEATHER_LON are not valid numbers — weather disabled.');
    return undefined;
  }
  return { lat, lon };
}

export function parseSteam(): ServerEnv['steam'] {
  const apiKey = process.env.STEAM_API_KEY;
  const steamId = process.env.STEAM_ID;
  if (!apiKey || !steamId) return undefined;
  if (!/^\d{17}$/.test(steamId)) {
    console.warn('⚠️  STEAM_ID is not a numeric SteamID64 (17 digits) — Steam disabled.');
    return undefined;
  }
  return { apiKey, steamId };
}

export function parseClashRoyale(): ServerEnv['clashRoyale'] {
  const apiKey = process.env.CLASH_ROYALE_API_KEY;
  const playerTag = process.env.CLASH_ROYALE_ID;
  if (!apiKey || !playerTag) return undefined;
  return { apiKey, playerTag };
}

export function parseClashOfClans(): ServerEnv['clashOfClans'] {
  const apiKey = process.env.CLASH_OF_CLANS_API_KEY;
  const playerTag = process.env.CLASH_OF_CLANS_ID;
  if (!apiKey || !playerTag) return undefined;
  return { apiKey, playerTag };
}

export function parseRoblox(): ServerEnv['roblox'] {
  const idOrUsername = process.env.ROBLOX_ID;
  if (!idOrUsername) return undefined;
  return { idOrUsername, robloSecurity: process.env.ROBLOSECURITY || undefined };
}

function parseRiotAccount(variable: 'RIOT_ID' | 'ALT_RIOT_ID', label: string): ServerEnv['valorant'] {
  const apiKey = process.env.HENRIKDEV_API_KEY;
  const riotId = process.env[variable];
  if (!apiKey || !riotId) return undefined;
  const [name, tag, ...rest] = riotId.split('#');
  if (!name || !tag || rest.length > 0) {
    console.warn(`⚠️  ${variable} must be in "Name#Tag" form — ${label} disabled.`);
    return undefined;
  }
  return { apiKey, name, tag, region: process.env.RIOT_REGION || 'eu' };
}

export function parseValorant(): ServerEnv['valorant'] {
  return parseRiotAccount('RIOT_ID', 'Valorant');
}

/** The alt shares the main account's HenrikDev key and region; it is independent of RIOT_ID being
 * set, so either account can be shown on its own. */
export function parseValorantAlt(): ServerEnv['valorantAlt'] {
  return parseRiotAccount('ALT_RIOT_ID', 'Valorant alt account');
}

export function parseSonarCloud(): ServerEnv['sonarCloud'] {
  const token = process.env.SONARCLOUD_TOKEN;
  const orgKey = process.env.SONARCLOUD_ORG;
  if (!token || !orgKey) return undefined;
  return { token, orgKey };
}

export function parseDashboardPush(): ServerEnv['dashboardPush'] {
  const url = process.env.DASHBOARD_PUSH_URL;
  const secret = process.env.DASHBOARD_PUSH_SECRET;
  if (!url || !secret) return undefined;
  return { url, secret };
}

/** Matches the linked status site's derived token so a feed URL cannot authenticate its push
 * endpoint. */
export function statusSiteCalendarFeed(
  pushUrl: string,
  pushSecret: string,
): { name: string; url: string } | undefined {
  try {
    const url = new URL(pushUrl);
    let pathname = url.pathname;
    while (pathname.endsWith('/')) pathname = pathname.slice(0, -1);
    if (url.protocol !== 'https:' || pathname !== '/api/push') return undefined;
    const token = createHmac('sha256', pushSecret).update('calendar-feed-v1').digest('base64url');
    url.pathname = '/api/calendar';
    url.search = '';
    url.searchParams.set('token', token);
    return { name: 'Status site', url: url.toString() };
  } catch {
    return undefined;
  }
}

export function loadEnv(): ServerEnv {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error(
      'DATABASE_URL is required. Add the shared Postgres connection URL to server/.env before starting the dashboard.',
    );
  }
  const host = process.env.HOST ?? '127.0.0.1';
  const pcControl = parsePcControl();
  const dashboardPush = parseDashboardPush();
  if (host !== '127.0.0.1' && host !== 'localhost') {
    console.warn(
      `⚠️  HOST=${host} exposes the dashboard WITHOUT authentication on your network. ` +
        'The intended setup is loopback + `tailscale serve 4821`.',
    );
  }
  return {
    port: Number(process.env.PORT ?? 4821),
    host,
    timezone: process.env.DASHBOARD_TIMEZONE ?? 'Europe/Oslo',
    isProduction: process.env.NODE_ENV === 'production',
    databaseUrl,
    weather: parseWeather(),
    github:
      process.env.GITHUB_TOKEN && process.env.GITHUB_USERNAME
        ? { token: process.env.GITHUB_TOKEN, username: process.env.GITHUB_USERNAME }
        : undefined,
    githubIssuesToken: process.env.GITHUB_ISSUES_TOKEN || undefined,
    icloud:
      process.env.ICLOUD_USERNAME && process.env.ICLOUD_APP_PASSWORD
        ? {
            username: process.env.ICLOUD_USERNAME,
            password: process.env.ICLOUD_APP_PASSWORD,
          }
        : undefined,
    calendarIcsFeeds: [
      ...parseCalendarIcsFeeds(),
      ...(dashboardPush ? [statusSiteCalendarFeed(dashboardPush.url, dashboardPush.secret)].filter(
        (feed): feed is { name: string; url: string } => feed !== undefined,
      ) : []),
    ],
    google:
      process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET
        ? {
            clientId: process.env.GOOGLE_CLIENT_ID,
            clientSecret: process.env.GOOGLE_CLIENT_SECRET,
          }
        : undefined,
    spotify:
      process.env.SPOTIFY_CLIENT_ID && process.env.SPOTIFY_CLIENT_SECRET
        ? {
            clientId: process.env.SPOTIFY_CLIENT_ID,
            clientSecret: process.env.SPOTIFY_CLIENT_SECRET,
          }
        : undefined,
    hue:
      process.env.HUE_CLIENT_ID && process.env.HUE_CLIENT_SECRET
        ? { clientId: process.env.HUE_CLIENT_ID, clientSecret: process.env.HUE_CLIENT_SECRET }
        : undefined,
    steam: parseSteam(),
    clashRoyale: parseClashRoyale(),
    clashOfClans: parseClashOfClans(),
    roblox: parseRoblox(),
    valorant: parseValorant(),
    valorantAlt: parseValorantAlt(),
    sonarCloud: parseSonarCloud(),
    dashboardPush,
    pcControl,
    codexRecovery: parseCodexRecovery(host, pcControl),
    palworldControl: parseControlTarget('PALWORLD_CONTROL_COMMAND', 'PALWORLD_CONTROL_SSH_HOST'),
    palworldControlScript: process.platform === 'win32' ? process.env.PALWORLD_CONTROL_SCRIPT?.trim() || undefined : undefined,
  };
}
