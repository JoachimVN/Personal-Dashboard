import { runClaudeUsagePty, type ClaudeProbeResult } from './claude.js';

// This process owns only one temporary read-only /usage PTY. An IPC result
// goes to its dashboard parent before native terminal cleanup can block.
const sessionId = process.argv[2];
if (!/^[0-9a-f-]{36}$/i.test(sessionId ?? '') || !process.send) {
  process.exit(1);
}
let reported = false;
function report(value: ClaudeProbeResult) {
  if (reported) return;
  reported = true;
  process.send?.(value);
}
report(await runClaudeUsagePty(sessionId, undefined, report));
process.disconnect?.();
