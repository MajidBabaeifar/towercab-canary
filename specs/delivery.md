# Delivery: from intent to production

**Status:** Built: DEL-1..26 · **Prefix:** DEL

## Purpose

An intent is the owner's description of a change. Once the owner merges it into the intents repo,
Towercab gives it a delegator: one agent that walks it through spec, plan, build and merge request,
deploy and watch, starts the agents that do the work, and talks to the owner. The intent's autonomy
says at which gate it stops for the owner.

## Requirements

### DEL-1 · The intents repo comes from the config
Towercab reads intents from one git repo named in its config, and only from its main branch.
- `delegator.config.json` → `intents`: `{ "path": "<local checkout>" }` or `{ "github": "owner/name" }`
  (cloned into the data folder). Pulled every `pollSeconds` (default 30).
- Intent files: `*.md` anywhere under `intentsDir` (default `intents/`), with front matter
  `title`, `repo`, `autonomy` (1–4, or `a1`…`a4`), optional `kind` (`feature`, `bug`, `chore`) and `short`
  (2–3 words).
- Verified by `tests/intents.test.ts`: "reads front matter and autonomy".

### DEL-2 · Only a merged intent starts, and only the owner merges intents
An intent starts only once its file is on main; agents may propose intents but never merge them.
- Gate 0 is the owner's merge into the intents repo. Towercab never writes to the intents repo.
- Intents already on main when Towercab first syncs are recorded as seen and not started, unless
  `startExisting` is true. Each intent starts once, ever (keyed by its file path).
- Verified by `tests/intents.test.ts`: "first sync records existing intents without starting them".

### DEL-3 · The stages
Every intent moves through the same stages: intent, spec, plan, build & MR, deploy, watch, then done or rollback.
- Stage keys: `intent`, `spec`, `plan`, `build`, `deploy`, `watch`, `done`, `rollback`.
- Verified by `tests/pipeline.test.ts`: "an a4 intent runs every stage to done".

### DEL-4 · Three gates, and autonomy says where it stops
Gate 1 merges the spec, gate 2 merges the plan, gate 3 merges the code and lets it deploy; an intent
at autonomy aN stops at gate N and passes the gates before it by itself, and a4 never stops.
- `needsOwner(gate, autonomy) = gate >= autonomy` (gates 1–3, autonomy 1–4).
- Verified by `tests/gates.test.ts`: "aN stops at gate N".

### DEL-5 · A builder and a verifier at each gate
Each of spec, plan and build is done by one builder agent and checked by one verifier agent, for at most
three rounds, before anyone else looks.
- Builder: works in its own worktree of the target repo on branch `bs/<intent>-<stage>`; it may edit and
  run commands there. Verifier: reads the change against the intent (and the spec and plan) and answers
  `{verdict: "pass" | "changes", findings, report}`. On `changes` the builder's session is resumed with the
  findings. Both stay alive (their sessions are kept) until the gate is passed.
- Verified by `tests/pipeline.test.ts`: "the verifier sends work back and the builder is resumed".

### DEL-6 · One pull request per stage, with one report
Towercab commits the builder's work, opens a pull request, and the verifier posts one comment: the
report of the whole review and its verdict.
- The rounds themselves are not posted; they stay in the agents' chats on the page.
- Spec: `specs/` of the target repo. Plan: `plans/<intent>.md`. Build: the code.
- Verified by `tests/pipeline.test.ts`: "each stage opens one PR with one verifier comment".

### DEL-7 · A gate never passes alone on a failing verdict
If the verifier still asks for changes after three rounds, the gate waits for the owner whatever the autonomy.
- Verified by `tests/pipeline.test.ts`: "a failing verdict stops at the gate even at a4".

### DEL-8 · The owner approves or asks for changes
At a gate the owner approves (the pull request is merged and the next stage starts) or asks for changes
(a new round starts with the owner's words).
- Through the delegator's chat (its tools `approve_gate`, `request_changes`) or the Approve button.
- Verified by `tests/pipeline.test.ts`: "owner feedback starts a new round".

### DEL-9 · Deploy, then watch, then done or rollback, always by themselves
After the code merges, deploy and watch run without the owner; a failing watch rolls back and tells the owner.
- Per repo, optional shell commands: `deploy` (run once; default: nothing, the merge deploys),
  `watch` (run every `watchEverySeconds`, default 60, for `watchMinutes`, default 10; exit 0 = healthy),
  `rollback` (run on a failed watch). After a rollback the delegator waits for the owner to decide.
- Verified by `tests/pipeline.test.ts`: "a failing watch rolls back and waits on the owner".

### DEL-10 · The delegator does no work itself
The delegator only talks with the owner, starts builders and verifiers, and reports back.
- Its Claude session has no file, shell or web tools, only its own: `get_status`, `investigate`, `fix_ci`, `delegate`,
  `merge_task`, `start`, `approve_gate`, `request_changes`, `retry`, `close`. What it needs to know it asks the
  investigator (DEL-21); what must change it hands to a builder.
- Verified by `tests/delegator.test.ts`: "the delegator has only its own tools".

### DEL-11 · Four statuses
A delegator is always in one of four statuses: waiting for the owner, agents working, waiting on something else, done.
- `owner` 👉 (a gate, a rollback, an error), `working` 🤖 (a builder or verifier runs), `waiting` 💤
  (deploy, watch, queued), `done` ✅. Sub-agents: `running` 🤖, `finished` ✅, `failed` ❌.
- Verified by `tests/pipeline.test.ts`: "status follows the work".

### DEL-12 · Survives a restart
After a restart each delegator carries on from the stage it was in.
- State is in SQLite (`<data>/towercab.db`). A stage that was running starts its rounds again.
- Verified by `tests/pipeline.test.ts`: "a restart resumes the stage".

### DEL-13 · Pull requests on GitHub, or a local repo
A target repo is either on GitHub (pull requests through `gh`) or a local git repo where a pull request is a branch.
- Repo config: `{ "name", "github": "owner/name" }` or `{ "name", "path": "/local/repo" }`.
- Verified by `tests/pipeline.test.ts` (local forge).

### DEL-14 · A fake mode to try it without spending
`--fake` runs every agent as a scripted stand-in, so the whole flow can be seen without calling Claude.
- Verified by every pipeline test.

### DEL-15 · Intents written for the earlier Towercab are read as they are
Towercab reads the existing intents repo without anyone rewriting it: the earlier format is mapped on read.
- Earlier format: a folder per intent, `intents/<id>-<slug>/intent.md` (`plan.md` and other files beside it are
  ignored), front matter `repo`, `u`, `i`, `a` (a1..a5), optional `stage`, `waiting`, `spec_pr`, `plan_pr`, `pr`,
  and the title in a `# Intent: <title>` heading. A file is in this format when it is an `intent.md` or has `u` and `i`.
- Autonomy: a1..a3 keep their gate (spec, plan, merge); a4 and a5 become a4; none is a2.
- Stage: none → intent (not started), `spec` → spec, `plan` → plan, `code`/`maintain` → build, `done` → done,
  `dropped` → done (closed). `spec_pr`, `plan_pr` and `pr` become the spec, plan and build pull requests, with no
  verifier verdict. `waiting` becomes "waits for you"; when it starts with "approve" or "merge" the intent waits at the gate.
- Priority `2i + u` under 7 marks it parked.
- The delegator's id is the intent's folder name.
- Verified by `tests/mapper.test.ts`: "mapper: an earlier intent reads its title, repo and autonomy",
  "mapper: stage, waiting and pull requests carry over", "mapper: only intent.md counts in a folder per intent",
  "mapper: an imported intent mid-way is held at its stage with its pull requests".

### DEL-16 · A held intent waits for the owner to say start
An intent picked up mid-way from the earlier Towercab, or any intent when `hold` is on, does nothing until the owner says start.
- Config `hold` (default false): every new delegator starts held. An imported intent past its start and not done is
  always held.
- Held: no agent runs and nothing is merged; the delegator shows 💤 (or 👉 when the earlier Towercab asked the
  owner something). The owner lets it go with "start" in the chat (the delegator's `start` tool) or the Start
  button; approving a gate also lets it go.
- Verified by `tests/mapper.test.ts`: "hold: a held intent waits until the owner says start".

### DEL-17 · Each intent gets a 2–3 word name
The sidebar and header use a short name; when the intent has no `short`, Towercab makes one.
- The first words of the title stand in at once (a leading product name dropped); then `titleModel` names it
  in 2–3 words in the background, one intent at a time. The fake runner keeps the stand-in.
- Verified by `tests/mapper.test.ts` (the stand-in) and by hand against Claude.

### DEL-18 · A CI fix starts from what GitHub says
The brief of a CI fix (DEL-19) carries the pull request's checks and the checks its base branch requires, so the
builder starts from the facts. (The delegator's own `github_pr` and `github_log` tools are removed: the investigator
reads GitHub now, DEL-21.)
- `gh pr view` with state, merge state, review and every check, plus the required checks from the branch's rulesets
  and classic protection.
- A required check that no job reports is named as such ("Never reported"), with the note that the fix is on the
  base branch, since GitHub shows it as a check that is still waiting.
- Verified by `tests/github.test.ts`: "github: a required check that never reports is named, with where the fix belongs",
  "github: the reader asks gh for the pull request and the branch rules".

### DEL-19 · The owner can have a pull request's CI fixed
When the owner asks, the delegator sends a builder to the pull request's own branch to fix its CI, and the fix is pushed there.
- Tool `fix_ci(pr, problem)`. The builder gets the problem and the current checks; it resumes the stage's builder
  session. When the fix belongs outside the pull request (a ruleset, a secret), it changes nothing and says what the
  owner must do. Works on a held intent; the gate and hold stay as they were.
- Verified by `tests/github.test.ts`: "github: the delegator reads its pull requests and can send a builder to fix CI".

### DEL-20 · The delegator delegates any other work
Anything the owner wants done outside the intent's own stages (a CI workflow, a fix on main, a GitHub setting such as
a ruleset) the delegator hands to a builder, checked by a verifier, in any configured repo.
- Tool `delegate(repo, task)`: task n runs on branch `tc/<intent>-task<n>` with builder and verifier rounds
  (agents `<intent>/task-<n>/builder|verifier`). Changed files open a pull request with the verifier's report; a
  change only on GitHub (a setting) opens none. `merge_task(n)` merges the pull request when the owner says so.
  The intent's own stage, gate and hold stay as they were. Tasks' pull requests show in the header.
- Verified by `tests/delegate.test.ts`: "delegate: a builder does side work in its own pull request, merged when the owner says".

### DEL-21 · An investigator reads everything for the delegator
When the delegator needs to know something, it asks the investigator: an agent that can read any file, GitHub
through `gh`, git and the web, and changes nothing. Its answer comes back to the delegator, and its whole session is
a read-only chat in the tree.
- Tool `investigate(question)`; one investigator per intent (`<intent>/investigate/investigator`), resumed for every
  question, one question at a time; its messages fall in chapters "Question 1", "Question 2"…; the delegator's chat
  links each question. The investigator gets the intent's state with the question.
- Investigator tools: Read, Glob, Grep, Bash, WebFetch, WebSearch. Bash runs in the SDK sandbox (writes only in
  `<data>/scratch/<intent>`; network to GitHub and package registries), and commands that change things (`gh pr
  merge`, `gh api -X PUT`, `git push`, `rm`, a redirect to a file…) are refused.
- Agents get the owner's GitHub login as `GH_TOKEN` (read once with `gh auth token`; sandboxed commands cannot reach
  the keyring), so `gh` works for the investigator and builders. Builders' sandbox reaches the same hosts.
- Verified by `tests/delegate.test.ts`: "access: the investigator reads freely but every change is refused",
  "investigate: the delegator asks a read-only investigator and gets its answer".

### DEL-22 · The per-intent agent is the delegator
The agent that walks an intent and talks with the owner is called the delegator (it was the babysitter).
- A database from before is carried over on start: table `babysitters` → `delegators`, column `agents.babysitter` →
  `delegator`, role `babysitter` → `delegator`.
- Verified by hand against the running database.

### DEL-23 · Agents get only Towercab's tools
Every agent session (delegator, investigator, builder, verifier, the title namer) loads only the tools Towercab gives
it, never the owner's own claude.ai connectors (Notion, Gmail, Railway, Render…).
- Option `strictMcpConfig: true` on every `query`: only the servers Towercab passes connect (its own tools, and
  connector tools the owner allowed, DEL-24). `disableClaudeAiConnectors` is not used: it would also block a
  connector passed on purpose.
- Why: without them each session carried about 250 connector tools, some 200k tokens on every turn (measured
  2026-11-23: a builder's first turn wrote 208k tokens of context; with them, 8k), and access no agent needs.
- Verified by `tests/delegate.test.ts`: "agents: every session leaves out the owner's claude.ai connectors", and by
  hand: a session's init lists only its own tools and no MCP servers.

### DEL-24 · An agent can ask for a connector's tools
When an investigator or a builder needs one of the owner's claude.ai connectors (a Notion page, a Railway log), it
asks for the tools it needs and says why; it never gets a connector it didn't ask for.
- Tool `request_connector(connector, tools, why)` for investigators and builders. `connector` is a name from the
  owner's connectors (Notion, Gmail, Railway…); `tools` are tool names of that connector. Towercab knows the
  connectors and their tools from one session's `mcpServerStatus()`, cached a day.
- The agent's turn ends after asking. Once allowed, an investigator is resumed by itself to finish the question; a
  builder has the tools from its next round.
- An allowed tool reaches a session as a `claudeai-proxy` server with only that connector, the tools not allowed
  left out of the session (`disallowedTools`), so they cost nothing.
- Verified by `tests/connectors.test.ts`: "connectors: an agent asks and its delegator waits for the owner",
  "connectors: an allowed tool loads only that tool of that connector".

### DEL-25 · The owner allows or denies, and a permit lasts for the role
Each request shows as a card in the delegator's chat with Allow and Deny; the intent waits for the owner (👉) until
then. An allowed tool is remembered for that role (every investigator, or every builder) until the owner revokes it
on the permits page.
- `POST /api/request/<id>/allow|deny`; page `#/permits` lists the permits by role with Revoke, and the connectors.
- Denied: the agent is told no on its next turn and goes on without it.
- Verified by `tests/connectors.test.ts`: "connectors: a permit lasts for the role until revoked",
  "connectors: a denied request is told to the agent".

### DEL-26 · The investigator gets only read-only tools
The investigator stays read-only with connectors too: it may only ask for, and only use, tools the connector marks
read-only (`annotations.readOnly`). A builder may ask for write tools; the card says plainly that they write.
- Verified by `tests/connectors.test.ts`: "connectors: the investigator cannot ask for a tool that writes".

## Out of scope

- Intents that span several repos.
- What happens after a rollback beyond telling the owner.
- The ongoing agents (refactoring, telemetry, logs and monitoring, on-call): next.
- Team logins.

## Decisions

- Agents run through the Claude Agent SDK; the builder runs in the SDK's sandbox with `acceptEdits`.
- The rounds stay off GitHub (only the final report is posted) so a public repo shows no agent chatter.
