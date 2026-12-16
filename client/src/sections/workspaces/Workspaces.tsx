import { useEffect, useState, type FormEvent } from 'react';
import type { WorkspaceBoard, WorkspaceRun } from '@personal-dashboard/shared';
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

export function GameLinks({ board }: Readonly<{ board: WorkspaceBoard }>) {
  const simulations = board.projects.some(({ targets }) => targets.length);
  const pcLinks = board.desktop === 'offline' ? [] : board.projects.flatMap(({ id, tools }) => {
    const shortcut = tools.find(({ mode }) => mode === 'local');
    return shortcut ? [{ ...shortcut, id }] : [];
  });

  return (
    <nav id="game-tools" className="game-links" aria-label="Game links">
      <ul>
        {board.projects.map((project) => (
          <li key={project.id}>
            <a href={projectHome(project)}>{project.title} <span aria-hidden="true">↗</span></a>
          </li>
        ))}
      </ul>
      {(simulations || pcLinks.length > 0) && (
        <ul className="game-links-secondary">
          {pcLinks.map(({ id, href, label }) => (
            <li key={id}><a href={href}>{label} (PC)</a></li>
          ))}
          {simulations && <li><a href="#/games/simulations">Simulations</a></li>}
        </ul>
      )}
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
