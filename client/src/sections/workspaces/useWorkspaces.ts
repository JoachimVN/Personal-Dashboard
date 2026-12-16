import { useCallback, useEffect, useState } from 'react';
import { workspaceBoardSchema, type WorkspaceBoard, type WorkspaceRun } from '@personal-dashboard/shared';

export function useWorkspaces() {
  const [board, setBoard] = useState<WorkspaceBoard | null>(null);
  const [disconnected, setDisconnected] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const reload = useCallback(() => setRefresh((value) => value + 1), []);

  useEffect(() => {
    if (import.meta.env.VITE_DEMO === 'true') return;
    const controller = new AbortController();
    let timer: number;
    async function load() {
      try {
        const response = await fetch('/api/workspaces', {
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5_000)]),
          cache: 'no-store',
        });
        if (response.status === 404) {
          setBoard(null);
        } else {
          if (!response.ok) throw new Error('Workspace request failed.');
          setBoard(workspaceBoardSchema.parse(await response.json()));
        }
        setDisconnected(false);
      } catch {
        if (!controller.signal.aborted) setDisconnected(true);
      } finally {
        if (!controller.signal.aborted) timer = window.setTimeout(load, 5_000);
      }
    }
    void load();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [refresh]);

  return { board, disconnected, reload };
}

export async function startWorkspaceRun(request: Pick<WorkspaceRun, 'project' | 'target' | 'battles' | 'seed'>) {
  const response = await fetch('/api/workspaces/runs', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Workspace-Action': 'simulation' },
    body: JSON.stringify(request),
    signal: AbortSignal.timeout(8_000),
  });
  if (response.ok) return;
  const body = await response.json().catch(() => null);
  throw new Error(typeof body?.error === 'string' ? body.error : 'The simulation could not start.');
}
