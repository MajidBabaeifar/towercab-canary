# Safety

Status: Live
Prefix: SAF

## Purpose

tcb runs on one machine for one person. Its agents cannot reach out or push, except the actors the
workflow file allows to push (SAF-5).

## Requirements

### SAF-1 · Local only

The server listens on 127.0.0.1 and only answers requests with its token from a local origin.

- Per-launch token in `run/server.token` (0600); `Host` must be `127.0.0.1:<port>` or
  `localhost:<port>`; a present `Origin` must match. HTTP and WebSocket alike.
- Verified by: `server: wrong token is 401`, `server: foreign host or origin is 403`

### SAF-2 · No pushing by default

No session can push unless its actor has `push: true` (SAF-5).

- Every session tcb starts gets git config through its environment (`GIT_CONFIG_COUNT`, so the
  user's repo config is untouched): `core.hooksPath` pointing at a `pre-push` hook that exits 1,
  `url.no-push-blocked://.pushInsteadOf` for every remote form, and `push.default=nothing`.
- Agents are also denied `git push`, `git fetch`, `git pull` and `git clone` by the Claude Code deny
  list and by tcb's PreToolUse hook (`tcb hook pretool`).
- Verified by: `workspace: push is blocked`

### SAF-3 · No remote tools, no secrets

Agents cannot run remote tools and do not see secret environment variables.

- Denied commands for agents: glab, gh, curl, wget, ssh, scp, rsync, nc, ncat, telnet, ftp, sftp,
  plus `security.agent_disallowed_commands`: in Claude Code's deny list and checked again by the
  PreToolUse hook against every word of a Bash command. Env vars matching `env_deny`
  (default `*TOKEN*`, `*SECRET*`, `*PASSWORD*`, `*_KEY`, `AWS_*`) are removed.
- When tcb runs inside a Claude Code session (`CLAUDECODE` set), agents get none of that session's
  `CLAUDE*` variables (ids, sockets, child markers), except `CLAUDE_CONFIG_DIR` and `CLAUDE_CODE_USE_*`.
- `security.unsafe_agent_args: refuse` rejects agent args like `--dangerously-skip-permissions`.
- Verified by: `security: env deny filters secrets`, `security: unsafe agent args are refused`,
  `security: agents do not inherit a parent Claude Code session`

### SAF-4 · Pre-trusted workspaces

Claude Code does not ask whether to trust a folder tcb created for an item.

- Before tcb launches a `claude` session it sets `projects["<cwd>"].hasTrustDialogAccepted = true`
  in Claude Code's config (`$CLAUDE_CONFIG_DIR/.claude.json`, else `~/.claude.json`), keeping every
  other key. Only for folders tcb owns: item workspaces under `<home>/run/ws/` and the tcb home. The file is rewritten atomically; an unreadable file is left alone.
- `security.pretrust_workspaces: false` switches this off; then Claude Code's prompt is detected
  instead (UI-9).
- Verified by: `security: claude sessions start in pre-trusted workspaces`

### SAF-5 · Actors that may push

An actor the workflow file marks with `push: true` can push its branch and use GitHub, so a flow
can open the pull request, follow CI and merge on its own.

- Its sessions get no no-push git config (SAF-2), and `git push`, `git fetch`, `git pull` and `gh`
  are left out of its Claude Code deny list and allowed by the PreToolUse hook. The other remote
  tools (curl, ssh, ...) stay denied. The session row carries `flags.push: true`.
- `keep_env` names are passed through even when `env_deny` matches them, so `GH_TOKEN` can reach
  `gh`. Other actors still see no secrets.
- Verified by: `security: a push actor can push and use gh`, `security: other actors still cannot push`
