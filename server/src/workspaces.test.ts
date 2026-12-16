import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { once } from 'node:events';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import express from 'express';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createWorkspaceAppProxy, createWorkspacesRouter, workspacesConfigSchema } from './workspaces.js';

let dir: string;
let close: (() => Promise<unknown>) | undefined;

beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), 'dashboard-workspaces-')); });
afterEach(async () => {
  await close?.();
  close = undefined;
  rmSync(dir, { recursive: true, force: true });
});

async function serve() {
  const config = workspacesConfigSchema.parse({
    desktopFile: path.join(dir, 'desktop.json'),
    runFile: path.join(dir, 'runs.json'),
    projects: [{
      id: 'example', title: 'Example', home: 'https://example.test/home',
      snapshotFile: path.join(dir, 'snapshot.json'),
      tools: [{ label: 'Archive', href: 'https://example.test/', mode: 'snapshot' }],
      targets: ['pi', 'windows'].map((id) => ({
        id, executable: process.execPath, cwd: dir,
        args: ['-e', 'setTimeout(() => console.log(process.argv.slice(1).join(" ")), 250)', '{battles}', '{seed}'],
      })),
    }],
  });
  const app = express();
  app.use(express.json());
  app.use('/api/workspaces', createWorkspacesRouter(config));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  close = () => new Promise((resolve) => server.close(resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Test server did not start.');
  const url = `http://127.0.0.1:${address.port}/api/workspaces`;
  return {
    get: () => fetch(url),
    run: (target: string, authorized = true) => fetch(`${url}/runs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(authorized ? { 'X-Workspace-Action': 'simulation' } : {}) },
      body: JSON.stringify({ project: 'example', target, battles: 5, seed: 42 }),
    }),
  };
}

describe('private workspaces', () => {
  it('forwards only configured tools on the private app origin', async () => {
    const upstreamApp = express();
    upstreamApp.use(express.json());
    upstreamApp.get('/', (req, res) => res.json({ query: req.query }));
    upstreamApp.post('/api/tool', (req, res) => res.json(req.body));
    const upstream = upstreamApp.listen(0, '127.0.0.1');
    await once(upstream, 'listening');
    const address = upstream.address();
    if (!address || typeof address === 'string') throw new Error('Upstream did not start.');
    const app = express();
    const host = 'workspace.example.test:8443';
    app.use(createWorkspaceAppProxy(workspacesConfigSchema.parse({
      runFile: path.join(dir, 'runs.json'),
      projects: [{
        id: 'example', title: 'Example',
        tools: [{ label: 'Tools', href: `https://${host}/project` }],
        proxy: { host, port: address.port, paths: ['/project', '/api/tool'], prefixes: ['/assets/'], entry: '/project' },
      }],
    })));
    const gateway = app.listen(0, '127.0.0.1');
    await once(gateway, 'listening');
    close = () => Promise.all([gateway, upstream].map((server) => new Promise((resolve) => server.close(resolve))));
    const endpoint = gateway.address();
    if (!endpoint || typeof endpoint === 'string') throw new Error('Gateway did not start.');
    const url = `http://127.0.0.1:${endpoint.port}`;
    const send = (pathname: string, body?: string) => new Promise<{ status: number; text: string }>((resolve, reject) => {
      const req = request(url + pathname, {
        method: body ? 'POST' : 'GET',
        headers: { host, ...(body ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } : {}) },
      }, (res) => {
        let text = '';
        res.setEncoding('utf8').on('data', (chunk: string) => { text += chunk; });
        res.on('end', () => resolve({ status: res.statusCode ?? 0, text }));
      });
      req.on('error', reject);
      req.end(body);
    });
    expect((await fetch(`${url}/project`)).status).toBe(404);
    expect(await send('/project?tab=inventory')).toEqual({ status: 200, text: '{"query":{"tab":"inventory"}}' });
    expect(await send('/api/tool', '{"count":5}')).toEqual({ status: 200, text: '{"count":5}' });
    expect((await send('/assets/folder%2f..%2f..%2fconfig.json')).status).toBe(400);
  });

  it('keeps the last save available when the Windows heartbeat expires', async () => {
    const stamp = '2026-01-01T00:00:00Z';
    writeFileSync(path.join(dir, 'desktop.json'), JSON.stringify({ observedAt: stamp, active: ['example'] }));
    writeFileSync(path.join(dir, 'snapshot.json'), JSON.stringify({ capturedAt: stamp }));
    const app = await serve();
    const response = await app.get();
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(await response.json()).toMatchObject({
      desktop: 'offline', projects: [{
        home: 'https://example.test/home', available: true, active: false, snapshot: { capturedAt: stamp },
        targets: [{ id: 'pi', ready: true }, { id: 'windows', ready: false }],
      }],
    });
    expect((await app.run('windows')).status).toBe(409);
  });

  it('runs independent jobs on both machines and keeps their results', async () => {
    writeFileSync(path.join(dir, 'desktop.json'), JSON.stringify({ observedAt: new Date().toISOString() }));
    const app = await serve();
    expect((await app.run('pi', false)).status).toBe(403);
    expect((await app.run('pi')).status).toBe(202);
    expect((await app.run('windows')).status).toBe(202);
    expect((await app.run('pi')).status).toBe(409);
    await expect.poll(async () => {
      const board = await (await app.get()).json();
      return board.runs.map(({ status, output }: { status: string; output: string }) => [status, output]);
    }).toEqual([['completed', '5 42'], ['completed', '5 42']]);
  });
});
