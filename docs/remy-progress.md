# Remy project progress

The private Remy section is a passive view of the desktop's existing A Gentlemen's
Dispute project handoffs and completed build/test markers. It does not launch an
AI request, poll ChatGPT, read assistant transcripts, or start the desktop.

## Enable on the Pi only

The service must bind to loopback, use private Tailscale Serve (not Funnel), and
have its existing local `PC_CONTROL_COMMAND` bridge. Configure the following in
the Pi dashboard's ignored `.env` and restart the dashboard service:

```dotenv
REMY_PROGRESS_ENABLED=1
# Exact Tailscale owner identity and private HTTPS host; may reuse the already
# configured CODEX_RECOVERY_OWNER_LOGIN and CODEX_RECOVERY_SERVE_HOST instead.
# REMY_PROGRESS_OWNER_LOGIN=your-login
# REMY_PROGRESS_SERVE_HOST=your-private-host.ts.net
```

The fixed desktop read-only command calls the script from the normal Windows
`GitHub/Personal-Dashboard/scripts/pc-control/remy-progress.ps1` checkout. Copy
that file to the desktop checkout when deploying a scoped update. No unrelated
repo changes or extra agent messaging are required. The private hash route is
`#/remy`. The public Portfolio demo excludes it; anonymous requests and other
tailnet users cannot read the private source or cached data.

## What the view means

- Handoffs are limited to the latest 20 parsed headings from the existing
  `docs/AGENT-CHAT.md`. No body text, paths, raw logs, prompts, model activity or
  files are sent to the dashboard. An explicit request for an answer is labeled
  “Asked for reply”; it isn't assumed still pending. Untimed headings retain
  the original date instead of inventing a timestamp.
- Native process names are only the existing three isolated test-game copies.
  “None observed” does not indicate Remy, Claude or Codex is idle. No process
  owner is inferred.
- A nonempty native fixture `ok.txt`, generated capture, and pack manifest are
  **positive markers**, not final quality checks or release approval. The scan
  is recent and bounded, not a complete project inventory.
- The client reads progress only while the Remy page is visible, at most once
  per minute. The Pi coalesces simultaneous reads, uses a fixed seven-second
  timeout, backs off failed reads, and never wakes the PC. It preserves only one
  small selected-data snapshot in its private `.data` directory (no public
  widget/history/mirror API, no SSE, no status-site push).
- “Last observed” means a previously successful observation: current test
  processes are unknown when the desktop is unreachable. Project handoffs are
  distinct from the broader Activity view in ChatGPT.

Run the metadata fixture on Windows with
`pwsh -NoProfile -File scripts/pc-control/remy-progress.test.ps1`; route,
authentication, cache and timeout tests are in `server/src/remyProgress.test.ts`.
