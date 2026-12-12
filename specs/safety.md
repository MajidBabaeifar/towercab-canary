# Safety

Status: Draft
Prefix: SAF

## Purpose

wf runs on one machine for one person, and its agents cannot reach out or push.

## Requirements

### SAF-1 · Local only

The server listens on 127.0.0.1 and only answers requests with its token from a local origin.

- Per-launch token in `run/server.token` (0600); `Host` must be `127.0.0.1:<port>` or
  `localhost:<port>`; a present `Origin` must match. HTTP and WebSocket alike.
- Verified by: `server: wrong token is 401`, `server: foreign host or origin is 403`

### SAF-2 · No pushing

No worktree can push.

- Each worktree gets `remote.pushDefault` unset, `remote.<r>.pushurl = no-push://blocked`, and a
  `pre-push` hook that exits 1, through a per-worktree hooks path.
- Verified by: `workspace: push is blocked`

### SAF-3 · No remote tools, no secrets

Agents cannot run remote tools and do not see secret environment variables.

- Denied commands for agents: glab, gh, curl, wget, ssh, scp, rsync, nc, plus
  `security.agent_disallowed_commands`, passed to the adapter. Env vars matching `env_deny`
  (default `*TOKEN*`, `*SECRET*`, `*PASSWORD*`, `*_KEY`, `AWS_*`) are removed.
- `security.unsafe_agent_args: refuse` rejects agent args like `--dangerously-skip-permissions`.
- Verified by: `security: env deny filters secrets`, `security: unsafe agent args are refused`
