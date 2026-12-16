import { afterEach, describe, expect, it, vi } from 'vitest';
import { pcControlDataSchema } from '@personal-dashboard/shared';
import { parsePcControl } from '../env.js';
import {
  actionSettled,
  commandFor,
  createPcControlProvider,
  lastJsonLine,
  PcActionError,
  type PcRunner,
} from './pcControl.js';

const ONLINE = {
  state: 'online',
  checkedAt: '2026-12-09T22:00:00+00:00',
  ssh: { tailscale: true, lan: true },
  lanNeighbour: 'REACHABLE',
  tailscalePeerOnline: true,
  host: {
    ok: true,
    host: 'JOACHIM_DESKTOP',
    bootTime: '2026-12-09T11:44:57.5002490Z',
    uptimeSec: 37000,
    consoleUser: 'Joachim_Desktop\\Joach',
    locked: false,
  },
};
const OFF = { ...ONLINE, state: 'off', ssh: { tailscale: false, lan: false }, host: null };

const RUNNING_SESSION = {
  agent: 'claude',
  folder: 'Versed',
  phase: 'running',
  since: '2026-12-12T17:20:58+00:00',
  url: 'https://claude.ai/code/session_abc123',
  lastLine: 'https://claude.ai/code/session_abc123',
};

/** A fake `pc` behind pc-gate: answers `status` with whatever `status` holds, `agent-status`
 * with `agents` (a string = raw stdout, e.g. an old pc-gate's refusal), actions with `actionReply`. */
function fakePc(initial: object, actionReply: { stdout: string; code: number } = { stdout: '{"ok":true}', code: 0 }) {
  const calls: string[][] = [];
  let status: object = initial;
  let agents: object[] | string = [];
  const runner: PcRunner = async (args) => {
    calls.push(args);
    if (args[0] === 'status') return { stdout: `${JSON.stringify(status)}\n`, code: 0 };
    if (args[0] === 'agent-status') {
      if (typeof agents === 'string') return { stdout: agents, code: 2 };
      return { stdout: `${JSON.stringify({ ok: true, sessions: agents })}\n`, code: 0 };
    }
    return actionReply;
  };
  return {
    runner,
    calls,
    setStatus: (next: object) => (status = next),
    setAgents: (next: object[] | string) => (agents = next),
    /** Calls other than the background status polls. */
    actions: () => calls.filter((c) => c[0] !== 'status' && c[0] !== 'agent-status'),
  };
}

const signal = new AbortController().signal;

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('commandFor', () => {
  it('runs pc over ssh without prompting', () => {
    expect(commandFor({ kind: 'ssh', host: 'pi-pc' }, ['status'])).toEqual({
      file: 'ssh',
      args: ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5', 'pi-pc', 'status'],
    });
  });

  it('runs pc directly on the Pi', () => {
    expect(commandFor({ kind: 'local', command: '/home/joachim/.local/bin/pc' }, ['wake'])).toEqual({
      file: '/home/joachim/.local/bin/pc',
      args: ['wake'],
    });
  });

  it('sends the agent verbs through pc-gate as they are', () => {
    expect(commandFor({ kind: 'ssh', host: 'pi-pc' }, ['agent-start', 'claude', 'Versed']).args.slice(-3)).toEqual([
      'agent-start',
      'claude',
      'Versed',
    ]);
  });

  it('runs the pc-agent next to pc for the agent verbs on the Pi', () => {
    expect(commandFor({ kind: 'local', command: '/home/joachim/.local/bin/pc' }, ['agent-start', 'codex'])).toEqual({
      file: '/home/joachim/.local/bin/pc-agent',
      args: ['start', 'codex'],
    });
    expect(commandFor({ kind: 'local', command: '/home/joachim/.local/bin/pc' }, ['agent-status'])).toEqual({
      file: '/home/joachim/.local/bin/pc-agent',
      args: ['status'],
    });
  });
});

describe('lastJsonLine', () => {
  it('skips ssh noise before the JSON', () => {
    expect(lastJsonLine('Warning: Permanently added host\n{"ok":true}\n')).toEqual({ ok: true });
  });

  it('fails when there is no JSON', () => {
    expect(() => lastJsonLine('ssh: connect to host pi port 22: Connection refused\n')).toThrow();
  });
});

describe('parsePcControl', () => {
  it('prefers the local command', () => {
    vi.stubEnv('PC_CONTROL_COMMAND', '/home/joachim/.local/bin/pc');
    vi.stubEnv('PC_CONTROL_SSH_HOST', 'pi-pc');
    expect(parsePcControl()).toEqual({ kind: 'local', command: '/home/joachim/.local/bin/pc' });
  });

  it('accepts an ssh alias', () => {
    vi.stubEnv('PC_CONTROL_COMMAND', '');
    vi.stubEnv('PC_CONTROL_SSH_HOST', 'pi-pc');
    expect(parsePcControl()).toEqual({ kind: 'ssh', host: 'pi-pc' });
  });

  it('refuses a host that ssh would read as an option', () => {
    vi.stubEnv('PC_CONTROL_COMMAND', '');
    vi.stubEnv('PC_CONTROL_SSH_HOST', '-oProxyCommand=calc');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(parsePcControl()).toBeUndefined();
  });

  it('is off when neither is set', () => {
    vi.stubEnv('PC_CONTROL_COMMAND', '');
    vi.stubEnv('PC_CONTROL_SSH_HOST', '');
    expect(parsePcControl()).toBeUndefined();
  });
});

describe('createPcControlProvider', () => {
  it('is disabled without a target', () => {
    expect(createPcControlProvider(undefined).isConfigured()).toBe(false);
  });

  it('maps pc status into the widget schema', async () => {
    const pc = fakePc(ONLINE);
    const provider = createPcControlProvider({ kind: 'ssh', host: 'pi-pc' }, { runner: pc.runner });
    const data = pcControlDataSchema.parse(await provider.fetch(signal, false));
    expect(data).toEqual({
      state: 'online',
      checkedAt: ONLINE.checkedAt,
      reachableVia: { tailscale: true, lan: true },
      host: {
        host: 'JOACHIM_DESKTOP',
        bootTime: ONLINE.host.bootTime,
        uptimeSec: 37000,
        consoleUser: 'Joachim_Desktop\\Joach',
        locked: false,
      },
      pendingAction: null,
      agents: { sessions: [], claudeFolders: [] },
    });
    expect(pc.calls).toEqual([['status'], ['agent-status']]);
  });

  it('keeps a shutdown pending until the PC is off, polling faster meanwhile', async () => {
    const pc = fakePc(ONLINE);
    const provider = createPcControlProvider({ kind: 'ssh', host: 'pi-pc' }, { runner: pc.runner });
    await provider.act('shutdown');
    expect(pc.actions()).toEqual([['shutdown']]);
    expect(provider.nextRefreshMs?.(undefined)).toBe(5_000);
    expect((await provider.fetch(signal, false)).pendingAction?.action).toBe('shutdown');

    pc.setStatus(OFF);
    expect((await provider.fetch(signal, false)).pendingAction).toBeNull();
    expect(provider.nextRefreshMs?.(undefined)).toBe(30_000);
  });

  it('drops a pending action that never takes effect after ten minutes', async () => {
    let clock = new Date('2026-12-09T22:00:00Z');
    const pc = fakePc(ONLINE);
    const provider = createPcControlProvider({ kind: 'ssh', host: 'pi-pc' }, { runner: pc.runner, now: () => clock });
    await provider.act('shutdown');
    clock = new Date('2026-12-09T22:11:00Z');
    expect((await provider.fetch(signal, false)).pendingAction).toBeNull();
  });

  it('reports an unreachable PC without marking anything pending', async () => {
    const pc = fakePc(OFF, { stdout: '{"ok":false,"action":"shutdown","error":"unreachable"}\n', code: 3 });
    const provider = createPcControlProvider({ kind: 'ssh', host: 'pi-pc' }, { runner: pc.runner });
    await expect(provider.act('shutdown')).rejects.toEqual(new PcActionError('unreachable'));
    expect((await provider.fetch(signal, false)).pendingAction).toBeNull();
  });

  it('reports a failed ssh hop to the Pi as unavailable', async () => {
    const pc = fakePc(ONLINE, { stdout: '', code: 255 });
    const provider = createPcControlProvider({ kind: 'ssh', host: 'pi-pc' }, { runner: pc.runner });
    await expect(provider.act('restart')).rejects.toEqual(new PcActionError('pc-control-unavailable'));
  });
});

describe('agent remote control', () => {
  const target = { kind: 'ssh', host: 'pi-pc' } as const;

  it('reports sessions and the configured folders', async () => {
    const pc = fakePc(ONLINE);
    const codex = { ...RUNNING_SESSION, agent: 'codex', folder: null, url: null, lastLine: 'Pairing code: 123-456' };
    pc.setAgents([RUNNING_SESSION, codex]);
    const provider = createPcControlProvider(target, { runner: pc.runner, claudeFolders: ['Versed'] });
    const data = pcControlDataSchema.parse(await provider.fetch(signal, false));
    expect(data.agents).toEqual({ sessions: [RUNNING_SESSION, codex], claudeFolders: ['Versed'] });
  });

  it('keeps the power card working when the Pi has no agent verbs', async () => {
    const pc = fakePc(ONLINE);
    pc.setAgents('{"ok":false,"error":"not-allowed"}\n');
    const provider = createPcControlProvider(target, { runner: pc.runner });
    const data = await provider.fetch(signal, false);
    expect(data.state).toBe('online');
    expect(data.agents).toBeNull();
  });

  it('only passes on claude.ai links', async () => {
    const pc = fakePc(ONLINE);
    pc.setAgents([{ ...RUNNING_SESSION, url: 'https://claude.ai.evil.example/code' }]);
    const provider = createPcControlProvider(target, { runner: pc.runner });
    expect((await provider.fetch(signal, false)).agents?.sessions[0]?.url).toBeNull();
  });

  it('starts Claude in the root or a configured folder, and refuses any other folder', async () => {
    const pc = fakePc(ONLINE);
    const provider = createPcControlProvider(target, { runner: pc.runner, claudeFolders: ['Versed'] });
    await provider.fetch(signal, false);
    await provider.agent('start', 'claude', null);
    await provider.agent('start', 'claude', 'Versed');
    await provider.agent('stop', 'claude', 'Versed');
    await expect(provider.agent('start', 'claude', 'agd-mods')).rejects.toEqual(new PcActionError('invalid-folder'));
    expect(pc.actions()).toEqual([
      ['agent-start', 'claude'],
      ['agent-start', 'claude', 'Versed'],
      ['agent-stop', 'claude', 'Versed'],
    ]);
  });

  it('starts Codex without a folder only', async () => {
    const pc = fakePc(ONLINE);
    const provider = createPcControlProvider(target, { runner: pc.runner, claudeFolders: ['Versed'] });
    await provider.agent('start', 'codex', null);
    await provider.agent('stop', 'codex', null);
    await expect(provider.agent('start', 'codex', 'Versed')).rejects.toEqual(new PcActionError('invalid-folder'));
    expect(pc.actions()).toEqual([
      ['agent-start', 'codex'],
      ['agent-stop', 'codex'],
    ]);
  });

  it('shows a wake while starting on a PC that is off, and polls fast until the session is up', async () => {
    const pc = fakePc(OFF);
    const provider = createPcControlProvider(target, { runner: pc.runner });
    await provider.fetch(signal, false);
    await provider.agent('start', 'claude', null);
    expect(provider.nextRefreshMs?.(undefined)).toBe(5_000);

    pc.setAgents([{ ...RUNNING_SESSION, folder: null, phase: 'waking', url: null }]);
    expect((await provider.fetch(signal, false)).pendingAction?.action).toBe('wake');

    pc.setStatus(ONLINE);
    pc.setAgents([{ ...RUNNING_SESSION, folder: null }]);
    expect((await provider.fetch(signal, false)).pendingAction).toBeNull();
    expect(provider.nextRefreshMs?.(undefined)).toBe(30_000);
  });

  it('does not mark a wake when the PC is already on', async () => {
    const pc = fakePc(ONLINE);
    const provider = createPcControlProvider(target, { runner: pc.runner });
    await provider.fetch(signal, false);
    await provider.agent('start', 'codex', null);
    expect((await provider.fetch(signal, false)).pendingAction).toBeNull();
  });

  it('reports a refused start as failed', async () => {
    const pc = fakePc(ONLINE, { stdout: '{"ok":false,"error":"tmux-missing"}\n', code: 1 });
    const provider = createPcControlProvider(target, { runner: pc.runner });
    await expect(provider.agent('start', 'claude', null)).rejects.toEqual(new PcActionError('action-failed'));
  });
});

describe('actionSettled', () => {
  const requestedAt = '2026-12-09T22:00:00.000Z';

  it('treats a restart as done once the PC booted after the request', () => {
    const before = { ...ONLINE, host: { ...ONLINE.host, bootTime: '2026-12-09T11:44:57Z' } };
    const after = { ...ONLINE, host: { ...ONLINE.host, bootTime: '2026-12-09T22:00:40Z' } };
    expect(actionSettled({ action: 'restart', requestedAt }, before as never)).toBe(false);
    expect(actionSettled({ action: 'restart', requestedAt }, after as never)).toBe(true);
  });

  it('treats a wake as done once the PC is online', () => {
    expect(actionSettled({ action: 'wake', requestedAt }, OFF as never)).toBe(false);
    expect(actionSettled({ action: 'wake', requestedAt }, ONLINE as never)).toBe(true);
  });
});
