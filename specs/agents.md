# Agents and sessions

Status: Live
Prefix: AGT

## Purpose

Agents and scripts run in terminal sessions a person can watch and type into. Each item has a
coordinator. Agents change things only with the owner's word. Across items, a person (or any Claude
session they start) works through the CLI instead of a global agent (CLI-3).

## Requirements

### AGT-1 · Sessions in a terminal

Every agent and script runs in its own terminal that a person can watch; on an item with a
coordinator, the person types only into the coordinator's (UI-13).

- A PTY per session (`@homebridge/node-pty-prebuilt-multiarch`, so no compiler is needed); output
  is kept as a replay log under `run/sessions/<session>.log`.
- Verified by: `sessions: output is captured and replayable`

### AGT-2 · Adapters

An adapter says how an agent CLI is started.

- `claude`: Claude Code with tcb's MCP tools (pre-allowed: `permissions.allow: [mcp__tcb]`, since the
  tools enforce AGT-8 themselves), the item's command mode as more allow rules and, outside
  Claude's `auto` mode, `permissions.disableAutoMode: "disable"` (ENG-18), and `--permission-mode`
  from `permissions`
  (read_only → `default` with Edit, Write and NotebookEdit denied, edit → `acceptEdits`,
  review → Claude's `auto` mode with Edit, Write and NotebookEdit denied, for reviewers that run
  checks and read git history without stopping, auto → Claude's `auto` mode, where Claude's own
  safety check lets routine commands run and stops risky ones; never `bypassPermissions`, which
  would let anything through). `shell`: any CLI from an
  argv template (no resume, no tools). `mock`: scripted fake agent from the actor's `mock` file or a
  default that submits a passing output. `codex` and `opencode` are declared and refuse to launch.
- Prompt patterns: `adapters.<id>.prompt_patterns` (case-insensitive regexes, spaces ignored, since
  TUIs draw words with cursor moves). The `claude` adapter has built-in ones for Claude Code's folder
  trust and permission prompts.
- Verified by: `adapters: mock agent submits outputs`, `adapters: codex refuses to launch`,
  `adapters: claude argv carries permission mode and mcp config`

### AGT-3 · Coordinator

Each item has one long-lived coordinator session that hears about important events.

- Events in `inform` are written as plain sentences, one line per item (`[tcb] WI-2 order export as
  CSV: G1 spec approval is open and waits for the owner (approve | rework | owner) · review_spec gave
  verdict pass`), never JSON. They are queued and typed in as one batch after `debounce`, once the coordinator
  has been quiet for 1.5 s, nobody typed in `person_quiet`, and the person has no unsent line in
  that terminal. At most `max_live_coordinators` are live (the stalest unviewed one hibernates to
  make room); a crashed one restarts, at most 3 times in 10 minutes.
- An active item that has no coordinator at all (creating it failed before the coordinator started)
  gets one the next time the person acts on it (any `tcb op`, such as resume or rerun).
- Verified by: `coordinator: informs are debounced and sent when idle`,
  `coordinator: an item without one gets it when the person acts`

### AGT-4 · Hibernate and wake

Idle, unviewed agents go to sleep and wake when needed.

- After `hibernate_after` idle and unviewed, the session stops; selecting the row, attaching,
  typing or an important inform resumes it.
- A coordinator wakes in its saved conversation; when Claude has none for the folder it now runs in
  (never saved, or saved in a workspace tcb removed when the item finished), it starts fresh.
- Stopping or restarting tcb puts coordinators to sleep the same way; it never counts as a crash,
  so an item never shows "coordinator is down" just because tcb restarted.
- Verified by: `coordinator: hibernates and wakes on attach`,
  `coordinator: a restart leaves it asleep, not crashed`

### AGT-5 · Child questions

A step agent's question goes to the coordinator first, and to the person only if it can't answer.

- It reaches Your move if the coordinator is down or does not answer within `relay_timeout`. Even
  then the person answers through the coordinator, which passes the answer on (UI-13).
- A question closes when it is answered in the asking agent's terminal or by the coordinator, and also
  when the asking agent ends (its step finished, failed or was rerun), so an old question never stays
  in Your move. A restart of tcb does not close it: the agent resumes and still waits. Questions whose
  agent had already ended before tcb started are closed when it starts.
- A step agent that stops at a prompt in its terminal is reported to the coordinator once, as a
  `child_prompt` event informed like a child question, with the last lines of its screen; the
  coordinator answers it with `tcb_message` and `keys: true`.
- Verified by: `coordinator: child question relays to the person after timeout`,
  `coordinator: a question closes when its agent ends`

### AGT-6 · Helpers and the writer lock

The coordinator can start a few read-only helpers, and edits only when no builder is writing.

- `tcb_spawn` (or a message to an ended child) starts a read-only helper; at most 2 per item.
  `edits: never` denies coordinator edits; `while_no_writer` allows them while no edit-permission
  step runs.
- Verified by: `coordinator: at most two helpers`, `coordinator: writer lock`

### AGT-7 · Tools

Agents talk to tcb through MCP tools served by `tcb mcp`.

- Step agents: `tcb_context`, `tcb_submit`, `tcb_message`, `tcb_ask`, local git. Coordinator:
  `tcb_item`, `tcb_op`, `tcb_ask`, `tcb_propose`, `tcb_spawn`, `tcb_message`, `tcb_decide`, and
  `tcb_submit` while it leads the interview (ENG-16). The global agent and its tools are removed.
- `tcb_message {to, text, keys}` types `[from <name>] text` and Enter into the target, or with
  `keys: true` the raw text alone (to answer a prompt). `tcb_decide {choice, comment, owner_quote,
  decision}` settles an open approval, person step, proposal or held agent; it needs the owner's
  words like any action beyond own initiative (AGT-8).
- Verified by: `mcp: tools listed by role`

### AGT-8 · The owner's word

Agents may only do harmless things on their own; anything else needs the owner's word.

- Own initiative: read, message, ask, note, rename, escalate, rerun failed steps, lower autonomy
  (`max_own_actions_per_hour`). Any other action must quote a recent owner prompt asking for it
  (`owner_quote`, part of a line, at least two characters, the person sent in that session in the
  last hour), or it becomes a
  proposal the owner confirms or dismisses. `shell` agents cannot see owner prompts and always
  propose.
- Verified by: `owner word: other actions need a quote or become a proposal`

## Decisions

- `auto` means Claude's `auto` mode, not `bypassPermissions` (2026-12-17): builders need to run their
  own scripts and checks without a person approving each one, but nothing should get through unchecked.
  Claude's auto mode keeps a safety check on every command; bypass has none.
