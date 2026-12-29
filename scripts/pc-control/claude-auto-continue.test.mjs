import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { executeSetting, patchAutoContinue, policyPresent } from './claude-auto-continue.mjs';

const fixture = () => fs.mkdtempSync(path.join(os.tmpdir(), 'native-claude-setting-test-'));
test('updates only exact key and preserves all unrelated bytes and key order', () => {
  const original = '\uFEFF{\r\n  "permission": {"autoContinueAtUsageLimit": false},\r\n  "big": 99999999999999999999,\r\n  "autoContinueAtUsageLimit": true,\r\n  "date": "2026-12-26T00:00:00Z"\r\n}\r\n';
  assert.equal(patchAutoContinue(original, false), original.replace('"autoContinueAtUsageLimit": true', '"autoContinueAtUsageLimit": false'));
  const noKey = '{"nested":{"autoContinueAtUsageLimit":true},"unicode":"\u2603"}';
  const updated = patchAutoContinue(noKey, false);
  assert.ok(updated.startsWith(noKey.slice(0, -1)));
  assert.equal(JSON.parse(updated).autoContinueAtUsageLimit, false);
  assert.equal(JSON.parse(patchAutoContinue('{}', false)).autoContinueAtUsageLimit, false);
  assert.throws(() => patchAutoContinue('{"autoContinueAtUsageLimit":true,"autoContinueAtUsageLimit":false}', true), /invalid-settings/);
  assert.throws(() => patchAutoContinue('{"autoContinueAtUsageLimit":"false"}', true), /invalid-settings/);
  assert.throws(() => patchAutoContinue('{ invalid }', true), /invalid-settings/);
});
test('only fixture files are mutated, readback, policy and concurrency guard', () => {
  const root = fixture();
  const file = path.join(root, 'settings.json');
  const original = '{"model":"opus","env":{"A":"keep"},"nested":[true,{},[]]}\n';
  fs.writeFileSync(file, original);
  assert.deepEqual(executeSetting(file, 'status', () => false), {ok:true,enabled:true,explicit:false,managed:false,scope:'windows-user-default'});
  assert.equal(fs.readFileSync(file, 'utf8'), original);
  assert.equal(executeSetting(file, 'disable', () => false).enabled, false);
  assert.deepEqual(JSON.parse(fs.readFileSync(file,'utf8')), {...JSON.parse(original),autoContinueAtUsageLimit:false});
  assert.equal(executeSetting(file, 'enable', () => false).enabled, true);
  const before = fs.readFileSync(file, 'utf8');
  assert.throws(() => executeSetting(file, 'disable', () => true), /managed-settings/);
  assert.equal(executeSetting(file, 'status', () => true).managed, true);
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  const lock = path.join(root,'.personal-dashboard-auto-continue.lock');
  fs.writeFileSync(lock, 'held');
  assert.throws(() => executeSetting(file,'disable',()=>false), /settings-busy/);
  assert.equal(fs.readFileSync(file,'utf8'),before);
  fs.unlinkSync(lock);
  let calls = 0;
  // External preference edit racing just before replace: never overwrite it.
  assert.throws(() => executeSetting(file, 'disable', () => {
    if (++calls === 2) fs.writeFileSync(file, '{"external":true}');
    return false;
  }), /settings-changed/);
  assert.equal(fs.readFileSync(file,'utf8'),'{"external":true}');
  fs.unlinkSync(file); fs.rmdirSync(root);
});
test('conservatively detects policy sources', () => {
  const root = fixture(), remote=path.join(root,'remote-settings.json'), managed=path.join(root,'managed-settings.json'),dropins=path.join(root,'managed-settings.d');
  const sources={remote,managed,dropins};
  assert.equal(policyPresent(sources),false);
  assert.equal(policyPresent({...sources,registry:true}),true);
  fs.writeFileSync(remote,'{}'); assert.equal(policyPresent(sources),true); fs.unlinkSync(remote);
  fs.mkdirSync(dropins); fs.writeFileSync(path.join(dropins,'01-policy.json'),'{}'); assert.equal(policyPresent(sources),true);
  fs.unlinkSync(path.join(dropins,'01-policy.json')); fs.rmdirSync(dropins); fs.rmdirSync(root);
});
