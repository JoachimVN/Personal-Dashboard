import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { describe, expect, it, vi } from 'vitest';
import { claudeAutoContinueCommand, createClaudeAutoContinueRouter, createClaudeAutoContinueBridge } from './claudeAutoContinue.js';
import type { PcRunner } from './providers/pcControl.js';

const owner = { ownerLogin: 'owner@example.test', serveHost: 'private.example.test' };
const snapshot = { ok: true, enabled: true, explicit: false, managed: false, scope: 'windows-user-default' };
describe('Claude native user setting route', () => {
  it('fixed command only and serialized', async () => {
    expect(claudeAutoContinueCommand('status')).toEqual(['exec','--',expect.stringContaining('-Action status')]);
    expect(() => claudeAutoContinueCommand('enable; shutdown' as never)).toThrow();
    const runner = vi.fn<PcRunner>().mockResolvedValue({code:0,stdout:JSON.stringify({...snapshot, raw:'PRIVATE'})});
    const bridge = createClaudeAutoContinueBridge(runner);
    expect(await bridge('status')).toEqual(snapshot);
    const invalid = createClaudeAutoContinueBridge(vi.fn<PcRunner>().mockResolvedValue({code:1,stdout:JSON.stringify(snapshot)}));
    await expect(invalid('status')).rejects.toThrow();
  });
  it('denies public, rejects unconfirmed and wrong-scope requests, allows exact owner confirmation only', async () => {
    const runner = vi.fn<PcRunner>().mockResolvedValue({code:0,stdout:JSON.stringify(snapshot)});
    const app = express();
    app.use(express.json());
    app.use('/api/claude-auto-continue',createClaudeAutoContinueRouter(runner,owner));
    const server = app.listen(0,'127.0.0.1');
    await once(server,'listening');
    const url = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/api/claude-auto-continue';
    const { request } = await import('node:http');
    const call = (method: string, suffix: string, headers: Record<string,string>, body?: object) => new Promise<number>((resolve,reject) => {
      const req = request(url+suffix,{method,headers: {...headers,...(body?{'Content-Type':'application/json'}:{})}},res => { res.resume(); res.on('end',()=>resolve(res.statusCode!)); });
      req.on('error',reject); req.end(body?JSON.stringify(body):undefined);
    });
    try {
      const headers = {Host:owner.serveHost,'Tailscale-User-Login':owner.ownerLogin};
      expect(await call('GET','',{})).toBe(403);
      expect(await call('POST','/enable',headers,{confirm:'disable',scope:'windows-user-default'})).toBe(400);
      expect(await call('POST','/enable',headers,{confirm:'enable',scope:'account'})).toBe(400);
      expect(await call('POST','/enable',{...headers,Host:'public.example.test'},{confirm:'enable',scope:'windows-user-default'})).toBe(403);
      expect(runner).not.toHaveBeenCalled();
      expect(await call('GET','',headers)).toBe(200);
      expect(await call('POST','/enable',headers,{confirm:'enable',scope:'windows-user-default'})).toBe(200);
      expect(runner).toHaveBeenLastCalledWith(claudeAutoContinueCommand('enable'));
    } finally { await new Promise<void>(resolve=>server.close(()=>resolve())); }
  });
});
