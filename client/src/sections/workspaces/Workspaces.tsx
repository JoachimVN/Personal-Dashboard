import { useEffect, useState, type FormEvent } from 'react';
import {
  palworldHostResponseSchema, type PalworldHost, type WorkspaceBoard, type WorkspaceRun,
} from '@personal-dashboard/shared';
import { relativeTime } from '../../lib/time';
import { ThemeToggle } from '../../components/ThemeToggle';
import { startWorkspaceRun } from './useWorkspaces';
import './workspaces.css';

type Project = WorkspaceBoard['projects'][number];
const MACHINES = { pi: 'Raspberry Pi', windows: 'Windows PC' } as const;
const RUN_STATUS = { running: 'Running', completed: 'Complete', failed: 'Failed', interrupted: 'Interrupted' } as const;
const TIME = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

function Status({ children, active = false }: Readonly<{ children: string; active?: boolean }>) {
  return <span className="workspace-status" data-active={active}><i />{children}</span>;
}

function projectHome(project: Project) {
  return project.home ?? project.tools[0].href;
}

/** Palworld hosting state for the footer card, polled while the page is visible. */
function usePalworldHosting(enabled: boolean) {
  const [state, setState] = useState<PalworldHost | null>(null);
  useEffect(() => {
    if (!enabled || import.meta.env.VITE_DEMO === 'true') return;
    const controller = new AbortController();
    async function poll() {
      if (document.visibilityState === 'hidden') return;
      try {
        const response = await fetch('/api/palworld', { signal: controller.signal, cache: 'no-store' });
        if (!response.ok) throw new Error('Palworld hosting is unavailable.');
        setState(palworldHostResponseSchema.parse(await response.json()));
      } catch {
        if (!controller.signal.aborted) setState(null);
      }
    }
    void poll();
    const timer = window.setInterval(poll, 15_000);
    document.addEventListener('visibilitychange', poll);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', poll);
    };
  }, [enabled]);
  return state;
}

const HOSTING_PHASES = new Set(['in-game', 'ready', 'waking', 'sign-in', 'starting', 'stopping']);

/** The card's one live line: hosting a world, open on the PC, or when it was last synced. */
export function liveState(project: Project, desktop: WorkspaceBoard['desktop'], palworld: PalworldHost | null) {
  const job = project.id === 'palworld' ? palworld?.job : undefined;
  if (job && 'worldId' in job && HOSTING_PHASES.has(job.phase)) {
    const world = palworld?.worlds.find(({ id }) => id === job.worldId)?.name ?? 'a world';
    const text = job.phase === 'stopping' ? `Saving ${world}…` : job.phase === 'ready' || job.phase === 'in-game'
      ? `Hosting ${world}` : `Opening ${world}…`;
    return { text, active: true };
  }
  if (project.active || job?.phase === 'game-open') return { text: 'Open on PC', active: true };
  if (desktop === 'offline') return { text: 'PC offline', active: false };
  if (project.snapshot) return { text: `Synced ${relativeTime(project.snapshot.capturedAt)}`, active: false };
  return null;
}

function Avatar({ project }: Readonly<{ project: Project }>) {
  const [failed, setFailed] = useState(false);
  if (project.icon && !failed) {
    return <img className="game-card-avatar" src={project.icon} alt="" loading="lazy" onError={() => setFailed(true)} />;
  }
  const hue = [...project.id].reduce((sum, char) => sum + char.charCodeAt(0), 0) * 47 % 360;
  return (
    <span className="game-card-avatar game-card-monogram" style={{ '--avatar-hue': hue } as React.CSSProperties} aria-hidden="true">
      {project.title.split(/\s+/).slice(0, 2).map((word) => word[0]).join('')}
    </span>
  );
}

export function GameLinks({ board }: Readonly<{ board: WorkspaceBoard }>) {
  const palworld = usePalworldHosting(board.projects.some(({ id }) => id === 'palworld'));
  return (
    <nav id="game-tools" className="game-links" aria-label="Game links">
      <ul>
        {board.projects.map((project) => {
          const live = liveState(project, board.desktop, palworld);
          const facts = project.snapshot?.facts.slice(0, 3) ?? [];
          return (
            <li key={project.id}>
              <a className="game-card" href={projectHome(project)}>
                <Avatar project={project} />
                <span className="game-card-body">
                  <span className="game-card-title">{project.title} <span aria-hidden="true">↗</span></span>
                  {live && <Status active={live.active}>{live.text}</Status>}
                  {facts.length > 0 && (
                    <span className="game-card-facts">
                      {facts.map(({ label, value }) => (
                        <span key={label}><small>{label}</small>{value}</span>
                      ))}
                    </span>
                  )}
                </span>
              </a>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

function ProjectRedirect({ project }: Readonly<{ project: Project }>) {
  const href = projectHome(project);
  useEffect(() => {
    window.location.replace(href);
  }, [href]);
  return <a className="workspace-back" href={href}>Open {project.title}</a>;
}

function RunForm({ project, runs, reload }: Readonly<{ project: Project; runs: WorkspaceRun[]; reload: () => void }>) {
  const [target, setTarget] = useState<WorkspaceRun['target']>(project.targets[0].id);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const machine = project.targets.find(({ id }) => id === target);
  const busy = runs.some((run) => run.target === target && run.status === 'running');

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setSending(true);
    setError(null);
    try {
      await startWorkspaceRun({
        project: project.id, target, battles: Number(form.get('battles')), seed: Number(form.get('seed')),
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The simulation could not start.');
    } finally {
      reload();
      setSending(false);
    }
  }

  return (
    <form className="workspace-run-form glass" onSubmit={(event) => void submit(event)}>
      <p>{project.title}</p>
      <fieldset>
        <legend className="sr-only">Simulation machine</legend>
        {project.targets.map(({ id, ready }) => (
          <label key={id} className="workspace-machine">
            <input type="radio" name="machine" value={id} checked={id === target} onChange={() => setTarget(id)} />
            <span>{MACHINES[id]}<small>{ready ? 'Available' : 'Offline'}</small></span>
          </label>
        ))}
      </fieldset>
      <div className="workspace-run-fields">
        <label>Battles<input name="battles" type="number" defaultValue={40} min={1} max={500} required /></label>
        <label>Seed<input name="seed" type="number" defaultValue={43} min={0} max={2_147_483_647} required /></label>
        <button disabled={sending || busy || !machine?.ready}>{sending ? 'Starting…' : busy ? 'Running…' : 'Run simulation'}</button>
      </div>
      {error && <p className="workspace-error" role="alert">{error}</p>}
    </form>
  );
}

function RunHistory({ runs, projects }: Readonly<{ runs: WorkspaceRun[]; projects: Project[] }>) {
  if (runs.length === 0) return <p className="workspace-empty">No runs yet.</p>;
  return (
    <div className="workspace-run-history">
      {runs.map((run) => (
        <details key={run.id}>
          <summary>
            <span><strong>{projects.find(({ id }) => id === run.project)?.title ?? 'Simulation'}</strong>
              <small>{MACHINES[run.target]} · {run.battles} battles · Seed {run.seed}</small></span>
            <Status active={run.status === 'running'}>{RUN_STATUS[run.status]}</Status>
          </summary>
          <p>Started <time dateTime={run.startedAt}>{TIME.format(new Date(run.startedAt))}</time></p>
          {run.output && <pre>{run.output}</pre>}
        </details>
      ))}
    </div>
  );
}

export function Workspaces({ board, disconnected, reload, tab }: Readonly<{
  board: WorkspaceBoard; disconnected: boolean; reload: () => void; tab: string;
}>) {
  if (tab !== 'simulations') {
    const project = board.projects.find(({ id }) => id === tab);
    return project ? <ProjectRedirect project={project} /> : <a href="#/games">Back to game links</a>;
  }

  const simulations = board.projects.filter(({ targets }) => targets.length);
  const desktop = board.desktop === 'online' ? 'PC online' : board.desktop === 'offline' ? 'PC offline' : 'PC status unknown';
  return (
    <div className="workspace-sim">
      <header className="workspace-sim-header">
        <a href="#/games" className="workspace-back">← Dashboard</a>
        <ThemeToggle />
      </header>
      <div className="workspace-sim-title">
        <h1>Simulations</h1>
        <Status active={board.desktop === 'online' && !disconnected}>{disconnected ? 'Connection lost' : desktop}</Status>
      </div>
      <div className="workspace-sim-grid">
        <div>{simulations.map((project) => (
          <RunForm key={project.id} project={project} runs={board.runs} reload={reload} />
        ))}</div>
        <section className="workspace-history glass" aria-label="Recent simulation runs">
          <h2>Run history</h2>
          <RunHistory runs={board.runs} projects={board.projects} />
        </section>
      </div>
    </div>
  );
}
