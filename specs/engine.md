# Engine

Status: Live
Prefix: ENG

## Purpose

The engine moves each work item through its route, runs its steps and gates, and keeps state so a
restart loses nothing.

## Requirements

### ENG-1 · Creating an item

A new item pins the workflow, picks its route, gets a workspace and enters its first stage.

- An item is `WI-<n>`; statuses active, blocked, done, dropped, cancelled. It pins the latest valid
  workflow version, picks its route (WF-8), starts its coordinator and enters the first stage, or
  the interview first (ENG-16). Its workspace is made at once for a local folder, and before the
  first stage runs when the repository must be cloned or fetched (REPO-3) or comes from the
  interview. A second open item for the same source ref is refused.
- Loading a source (`tcb load` or a poll, ENG-21) skips a ticket that already has an item, open or
  finished, so a finished ticket never comes back as a duplicate; `reopen` puts its item back to work.
- Verified by: `engine: create enters the first stage`, `engine: second open item for a source ref is refused`,
  `sources: a finished ticket is not loaded again`

### ENG-2 · Running a stage

A stage runs its steps in order, then its gate; a passing gate gives `pass`.

- Steps whose `when` is false are skipped. The outcome follows `on` (WF-12).
- Verified by: `engine: steps run in order then the gate`, `engine: when false skips the step`

### ENG-3 · Failures and retries

A failing step is retried, then the stage ends in `error` unless failure is allowed.

- `retry` extra attempts; then outcome `error`, unless `allow_failure`.
- Verified by: `engine: failed step retries then errors`, `engine: allow_failure continues`

### ENG-4 · Blocking

An item the engine cannot move on is blocked, with a reason.

- Causes: an unhandled outcome, an edge to `blocked`, an expression error, a reached visit cap.
- Verified by: `engine: unhandled outcome blocks with a reason`

### ENG-5 · Invalid agent outputs

An agent whose outputs do not match the schema is told what is wrong and asked to fix them.

- At most `output_nudges` (default 2) nudges, then the step fails. An agent that finishes while a
  person typed in the last `person_quiet` is held (Your move) until the person releases it.
- Verified by: `engine: invalid output nudges then fails`

### ENG-6 · Trail and progress

Every stage entry is logged, and the item shows a progress bar by phase.

- Trail rows: stage, visit (attempt) number, reason. Progress bar: one segment per phase
  (done/current/to-do) with marks at person gates; `progress: hide` leaves a stage out.
- Verified by: `engine: trail logs attempt and reason`, `engine: progress bar groups by phase`

### ENG-7 · Workspaces

Each item works in its own git worktree, so items never clash, even on one repository.

- `worktree` (default): `git worktree add -b tcb/{id}-{slug} <run>/ws/<item> <base>`, from a local
  folder or from tcb's cache of a remote repository (REPO-3). `none`: a plain folder. tcb itself
  never commits or pushes; it clones and fetches only into its cache.
- Verified by: `workspace: worktree on the item branch`

### ENG-8 · Diffs

The diff of an item is shown per attempt or for the whole item.

- Per attempt: since the commit at stage entry. Per item: since the base branch.
- Verified by: `workspace: diff per item and per attempt`

### ENG-9 · Admission

At most `max_running_sessions` agent sessions run at once; the rest wait, and work that is further
along goes first.

- When a slot frees up, it goes to the waiting step whose item is furthest along its route (a review
  before a new build), so started work finishes before new work starts. Among equals, first come,
  first served. Waiting steps show as `queued`.
- A stage marked `finishing: true` (short closing work, such as opening a pull request or merging)
  may also use `limits.finishing_slots` extra slots (default 1), which other steps never take. So a
  two-minute merge never waits hours behind builds that hold every normal slot.
- Verified by: `engine: admission queue is FIFO`, `engine: admission serves the furthest item first`,
  `engine: a finishing step uses the reserved slot`

### ENG-10 · Cancellation

Cancelling stops sessions gently, then kills them.

- Sessions get `cancel_grace` (default PT10S) after SIGTERM, then SIGKILL.
- Verified by: `engine: cancel stops the item`

### ENG-11 · Timers

Timers survive a restart and can be sped up for tests.

- Timers are stored with an absolute due time. `idle_timeout` only flags an agent as possibly
  waiting; `timeout` fails the step. `serve --time-scale f` divides every duration by f.
- Verified by: `engine: wait polls until an outcome`, `engine: wait timeout takes its outcome`

### ENG-12 · Workflow versions

An item keeps the flow it started with; global settings follow the latest valid file.

- Global keys (sources, adapters, limits, coordinator, ...) come from the latest valid version.
  Changes take effect with `tcb reload`.
- Verified by: `engine: item keeps its pinned flow after reload`

### ENG-13 · State and restart

State lives in SQLite, and a restart picks up where it left off without repeating unsafe work.

- Database `run/tcb.db`. After a restart, agents resume their sessions, idempotent scripts rerun,
  steps with `on_restart: block` or non-idempotent scripts block the item. Step runs and decisions
  belong to one stage entry, so a back-edge that resets visits never reuses an old result.
- Verified by: `engine: restart reruns idempotent scripts and blocks unsafe ones`

### ENG-14 · Sections

Every item sits in exactly one section that says who has to act.

- 🫵 Your move: blocked, approval or person step open, agent asks, agent waits for permission or
  seems idle, held finished agent, coordinator down, proposal waiting, talk required.
  🤖 Agent working: agent, gate check, system wait or coordinator working.
  💤 Waiting: a person-side poll, or queued. ✅ Done: done, dropped or cancelled.
  Each row has a short reason that does not repeat the stage: `waits for your approval (G1)`,
  `Build asks: which VAT table?`, `verify hit its visit cap`, `make running`, `coordinator waits for
  a permission: run git status --short | head; ls… (shell operators)` (ENG-22).
- Verified by: `sections: one section per item with a reason`

### ENG-15 · Operator actions

A person or agent can steer an item with a small set of actions, each with a reason.

- `resume`, `goto <stage> [--carry n=ref]`, `rerun <step>`, `start <step>`, `force <outcome>`,
  `set_autonomy <level>`, `reroute <workflow> [--to stage]`, `cancel`, `stop <session>`, `note`,
  `ask`, `ask_clear`, `name`, `escalate`, `standing_order <stage> <choice> [--if
  verdict_pass|always] [--for all]`, `standing_order_clear [<stage>] [--for all]`, `upgrade`, `reopen [<stage>]`.
- `reopen [<stage>]` puts a finished item back to work at that stage (default: the stage it
  finished in), for example one closed as done by mistake. Its workspace is made again from its
  branch, which tcb keeps.
- `upgrade` moves the item to the latest valid flow version, so a fix to the flow (an actor's
  permissions, a prompt) reaches an item already under way. Its route and stage must still exist;
  the current step starts again under the new version; an approval that was open is asked again.
- Each needs a reason and an expected item revision; a stale revision is rejected (HTTP 409).
  Final items accept only `note`, `name` and `reopen`.
- Verified by: `ops: stale revision is 409`, `ops: final item accepts only note and name`,
  `ops: goto and force`, `ops: standing order decides the next approval`, `ops: upgrade moves an item to the latest flow`,
  `ops: reopen puts a finished item back to work`, `ops: upgrade at an open gate asks again`

### ENG-16 · The interview

A ticket that lacks what the flow needs is interviewed before work starts, so the person fills the
gaps by answering questions instead of editing the ticket.

- A stage lists what it needs from an item: `needs: {<field>: <what it is>}`. `repo` and
  `base_branch` fill the item's own repository and base branch; any other name fills
  `item.fields`. A need is missing when the item has no value or an empty one.
- When a new item's route has a stage needing a missing field, the item enters the stage
  `@interview` (shown as Interview) before the first stage. Its one agent step runs the interview
  actor (WF-17), always read-only, in the tcb home. It gets the ticket, every stage on the route
  with what it needs, and the missing fields; it asks the person in its terminal and submits the
  output `fields`, one value per missing need.
- tcb sets the values on the item, makes its workspace and enters the route's first stage. A field
  still missing runs the interview again; at `interview.max_visits` the item is blocked naming the
  missing fields. An item missing nothing skips the interview.
- Verified by: `engine: a ticket missing a need is interviewed first`,
  `engine: a complete ticket skips the interview`

### ENG-17 · Remembered answers

When the person tells tcb to remember an answer, tcb gives the same answer to the same approval on
later items instead of asking again.

- `standing_order <stage> <choice> --for all` stores the order for the whole tcb home (table
  `standing_orders`), not only the item. Every later approval of that stage, in any item, is
  decided the same way (with the comment `remembered answer`), until `standing_order_clear <stage>
  --for all`. An item's own order wins, and an escalated item still waits. The coordinator does
  this when the person says to remember an answer.
- Verified by: `ops: a remembered answer decides later items`

### ENG-20 · Harmless commands need no OK

An agent never stops to ask before a command that only reads, and the flow can add the commands its
agents run all the time, such as the tests.

- Claude actors get `SAFE_COMMANDS` (`src/adapters.ts`) in their allow list: read-only git (`status`,
  `log`, `diff`, `show`, `branch`, `rev-parse`, `ls-files`, `blame`, `grep`, …), file reading (`ls`,
  `cat`, `head`, `tail`, `wc`, `grep`, `rg`, `sed -n`, …) and read-only `gh` (`pr view`, `pr diff`,
  `pr checks`, `run view`, …).
- `security.agent_allowed_commands` adds more (for example `npm test`, `go test`). Each entry
  `c` allows `Bash(c)` and `Bash(c:*)`.
- The deny list (`agent_disallowed_commands`, no push or network for actors without them, SAF-2,
  SAF-3) still wins over both.
- Verified by: `adapters: claude argv carries permission mode and mcp config`

### ENG-21 · Sources check by themselves

A source can say how often tcb should check it, and tcb then picks up new tickets on its own, in the
background, without anyone running `tcb load`.

- A `mock` or `plugin` source may set `poll: <duration>` (WF-5), at least `PT1M`. tcb loads from it
  when the server starts and then every `poll` after the last check ended, creating items exactly as
  `tcb load` would (accept, autonomy, defaults, route). A poll only takes new tickets: a ticket that
  already has an item, open or finished, is skipped, so a cancelled item does not come back on the
  next poll. `tcb load` checks at once and skips the same way (ENG-2).
- Refusals are noted only when they are new: a `polled` event (no item) lists the items created and
  the tickets refused for the first time, or for a new reason; a poll with nothing new writes no
  event. The refusals already noted are kept in the database (`meta`), so a restart does not note
  them again.
- A poll that fails (a plugin error, no network, a git error) never blocks the server: it is noted
  as a `poll_failed` event (once per distinct error, not on every retry) and retried at the next
  poll. Only one poll per source runs at a time. A reload picks up added, changed or removed `poll`
  keys.
- `tcb status` lists each polling source under `polls`: how often, when it last checked, when it
  checks next, and the last error.
- Verified by: `sources: a polling source picks up new tickets on its own`,
  `sources: a poll notes only new refusals`, `sources: a failing poll is noted and retried`,
  `workflow: poll must be at least a minute`

### ENG-22 · The question in the reason

When an agent waits at a permission prompt, its item's reason says what the agent asks for, so the
person knows without opening the terminal.

- tcb keeps a headless copy of every live terminal (`Live.screen()` in `src/sessions.ts`) and reads
  Claude Code's prompt box from it: from the solid rule above it to the `Do you want to …` line, split
  by its dashed rules into the tool (`Bash command`, `Read file`, …) with its description, the command
  or path, and why it asks. The reason becomes `<step> waits for a permission: <ask>` (or
  `coordinator waits for a permission: <ask>`), and the page shows the same reason in the row and the
  item's "waits for you" box. The short forms:
  - a path outside the workspace: `read /…/SKILL.md outside the workspace` (`edit` for an edit,
    `use` for a command), naming the last part of the path that is outside;
  - a command with shell operators or a variable Claude can't check: `run <command, up to 48
    characters> (shell operators)` or `(a variable it can't check)`; any other command: `run <command>`;
  - an edit or new file: `edit a.ts`, `create a.ts`, from the question itself; the folder trust
    prompt: `trust this folder`; another tool: its name and first line.
- When no prompt box can be read (another adapter, or a screen tcb does not recognise), the reason
  stays `<step> waits for a permission`. tcb only reads the screen; it never answers the prompt.
- Verified by: `sections: a permission prompt says what it asks`,
  `sections: a step waiting at a permission prompt names it in its reason`

## Out of scope

- Several people; items move between workflow versions.

## Decisions

- SQLite through `node:sqlite` (no native module).
