import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const KEY = 'autoContinueAtUsageLimit';
const fail = (message) => { throw new Error(message); };
const own = (obj, key) => Object.hasOwn(obj, key);

function readText(file) {
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 1024 * 1024) fail('invalid-settings');
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(fs.readFileSync(file));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

/** Parse strictly, then locate top-level value spans without reserializing any
 * unrelated key, string, whitespace, number, Unicode escape or newline. */
function inspect(text) {
  const input = text ?? '{}\n';
  const offset = input.startsWith('\uFEFF') ? 1 : 0;
  let object;
  try { object = JSON.parse(input.slice(offset)); } catch { fail('invalid-settings'); }
  if (!object || Array.isArray(object) || typeof object !== 'object') fail('invalid-settings');
  let i = offset;
  const ws = () => { while (/\s/.test(input[i] ?? '') && i < input.length) i++; };
  const string = () => {
    const start = i++;
    while (i < input.length) {
      if (input[i] === '\\') i += 2;
      else if (input[i++] === '"') break;
    }
    return JSON.parse(input.slice(start, i));
  };
  ws(); i++; ws();
  let span = null, count = 0, lastEnd = i;
  while (input[i] !== '}') {
    const key = string();
    ws(); i++; ws();
    const start = i;
    // JSON.parse validated the full structure above; walk bracket depth and
    // skip complete quoted strings until the top-level comma or closing brace.
    let depth = 0;
    while (i < input.length) {
      const char = input[i];
      if (char === '"') { string(); continue; }
      if (depth === 0 && (char === ',' || char === '}')) break;
      if (char === '{' || char === '[') depth++;
      if (char === '}' || char === ']') depth--;
      i++;
    }
    let end = i;
    while (/\s/.test(input[end - 1] ?? '') && end > start) end--;
    if (key === KEY) {
      if (span) fail('invalid-settings');
      span = { start, end };
    }
    count++; lastEnd = end;
    if (input[i] === ',') { i++; ws(); }
  }
  const value = own(object, KEY) ? object[KEY] : undefined;
  if (value !== undefined && typeof value !== 'boolean') fail('invalid-settings');
  return { input, enabled: value ?? true, explicit: value !== undefined, span, count, lastEnd, closing: i };
}

export function patchAutoContinue(text, enabled) {
  if (typeof enabled !== 'boolean') fail('invalid-action');
  const view = inspect(text);
  if (view.span) {
    return view.input.slice(0, view.span.start) + String(enabled) + view.input.slice(view.span.end);
  }
  // Insert after final value (before its original whitespace); an empty object
  // gets one property before its closing brace. Everything else stays byte-exact.
  const insertion = view.count ? view.lastEnd : view.closing;
  const property = (view.count ? ',' : '') + '\n  "' + KEY + '": ' + String(enabled);
  const patched = view.input.slice(0, insertion) + property + (view.count ? '' : '\n') + view.input.slice(insertion);
  if (inspect(patched).enabled !== enabled) fail('invalid-settings');
  return patched;
}

/** Known local policy sources only. If a policy exists, conservatively avoid
 * editing the user default at all rather than promise an effective switch. */
export function policyPresent({ remote, managed, dropins, registry = false }) {
  if (registry) return true;
  for (const file of [remote, managed]) {
    try { fs.lstatSync(file); return true; }
    catch (e) { if (e.code !== 'ENOENT') return true; }
  }
  try {
    return fs.readdirSync(dropins).some((entry) => !entry.startsWith('.') && entry.endsWith('.json'));
  } catch (error) { return error.code !== 'ENOENT'; }
}

function status(file, managed) {
  const text = readText(file);
  const parsed = inspect(text);
  return { ok: true, enabled: parsed.enabled, explicit: parsed.explicit, managed, scope: 'windows-user-default' };
}

/** Fixed setting, explicit requested state, no external execution. The lock
 * serializes dashboard requests; comparing the exact original bytes before
 * replace protects against other settings edits during preparation. */
export function executeSetting(file, action, managed) {
  if (!['status', 'enable', 'disable'].includes(action)) fail('invalid-action');
  if (action === 'status') return status(file, managed());
  if (managed()) fail('managed-settings');
  const parent = path.dirname(file);
  if (!fs.lstatSync(parent).isDirectory()) fail('invalid-settings');
  const lock = path.join(parent, '.personal-dashboard-auto-continue.lock');
  let lockFd;
  let temporary;
  try {
    try { lockFd = fs.openSync(lock, 'wx', 0o600); }
    catch (e) { if (e.code === 'EEXIST') fail('settings-busy'); throw e; }
    const before = readText(file);
    const old = inspect(before);
    const enabled = action === 'enable';
    if (old.enabled === enabled && old.explicit) return status(file, false);
    const after = patchAutoContinue(before, enabled);
    temporary = path.join(parent, '.personal-dashboard-settings-' + randomUUID() + '.tmp');
    const mode = before !== null ? fs.statSync(file).mode & 0o777 : 0o600;
    const fd = fs.openSync(temporary, 'wx', mode);
    try { fs.writeFileSync(fd, after, 'utf8'); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    if (managed()) fail('managed-settings');
    if (readText(file) !== before) fail('settings-changed');
    fs.renameSync(temporary, file);
    temporary = undefined;
    if (readText(file) !== after) fail('settings-changed');
    return status(file, false);
  } finally {
    if (temporary) try { fs.unlinkSync(temporary); } catch {}
    if (lockFd !== undefined) {
      fs.closeSync(lockFd);
      try { fs.unlinkSync(lock); } catch {}
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [, , action, registry] = process.argv;
    if (process.argv.length !== 4 || !['clear','managed'].includes(registry) || process.platform !== 'win32') fail('invalid-action');
    if (!process.env.USERPROFILE || !process.env.ProgramFiles || process.env.CLAUDE_CONFIG_DIR) fail('unsupported-config-scope');
    const base = path.join(process.env.USERPROFILE, '.claude');
    const system = path.join(process.env.ProgramFiles, 'ClaudeCode');
    const managed = () => policyPresent({
      remote: path.join(base, 'remote-settings.json'),
      managed: path.join(system, 'managed-settings.json'),
      dropins: path.join(system, 'managed-settings.d'),
      registry: registry === 'managed',
    });
    console.log(JSON.stringify(executeSetting(path.join(base, 'settings.json'), action, managed)));
  } catch (error) {
    const allowed = ['invalid-action', 'invalid-settings', 'settings-busy', 'settings-changed', 'managed-settings', 'unsupported-config-scope'];
    console.log(JSON.stringify({ ok: false, error: allowed.includes(error.message) ? error.message : 'settings-unavailable' }));
    process.exitCode = 1;
  }
}
