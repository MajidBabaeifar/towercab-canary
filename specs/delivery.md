# Delivery: from intent to production

**Status:** Built: DEL-1..14 · **Prefix:** DEL

## Purpose

An intent is the owner's description of a change. Once the owner merges it into the intents repo,
Babysitter gives it a babysitter: one agent that walks it through spec, plan, build and merge request,
deploy and watch, starts the agents that do the work, and talks to the owner. The intent's autonomy
says at which gate it stops for the owner.

## Requirements

### DEL-1 · The intents repo comes from the config
Babysitter reads intents from one git repo named in its config, and only from its main branch.
- `babysitter.config.json` → `intents`: `{ "path": "<local checkout>" }` or `{ "github": "owner/name" }`
  (cloned into the data folder). Pulled every `pollSeconds` (default 30).
- Intent files: `*.md` anywhere under `intentsDir` (default `intents/`), with front matter
  `title`, `repo`, `autonomy` (1–4, or `a1`…`a4`), optional `kind` (`feature`, `bug`, `chore`) and `short`
  (2–3 words).
- Verified by `tests/intents.test.ts`: "reads front matter and autonomy".

### DEL-2 · Only a merged intent starts, and only the owner merges intents
An intent starts only once its file is on main; agents may propose intents but never merge them.
- Gate 0 is the owner's merge into the intents repo. Babysitter never writes to the intents repo.
- Intents already on main when Babysitter first syncs are recorded as seen and not started, unless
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
Babysitter commits the builder's work, opens a pull request, and the verifier posts one comment: the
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
- Through the babysitter's chat (its tools `approve_gate`, `request_changes`) or the Approve button.
- Verified by `tests/pipeline.test.ts`: "owner feedback starts a new round".

### DEL-9 · Deploy, then watch, then done or rollback, always by themselves
After the code merges, deploy and watch run without the owner; a failing watch rolls back and tells the owner.
- Per repo, optional shell commands: `deploy` (run once; default: nothing, the merge deploys),
  `watch` (run every `watchEverySeconds`, default 60, for `watchMinutes`, default 10; exit 0 = healthy),
  `rollback` (run on a failed watch). After a rollback the babysitter waits for the owner to decide.
- Verified by `tests/pipeline.test.ts`: "a failing watch rolls back and waits on the owner".

### DEL-10 · The babysitter does no work itself
The babysitter only talks with the owner, starts builders and verifiers, and reports back.
- Its Claude session has no file or shell tools; only `get_status`, `approve_gate`, `request_changes`.
- Verified by `tests/babysitter.test.ts`: "the babysitter has only its own tools".

### DEL-11 · Four statuses
A babysitter is always in one of four statuses: waiting for the owner, agents working, waiting on something else, done.
- `owner` 👉 (a gate, a rollback, an error), `working` 🤖 (a builder or verifier runs), `waiting` 💤
  (deploy, watch, queued), `done` ✅. Sub-agents: `running` 🤖, `finished` ✅, `failed` ❌.
- Verified by `tests/pipeline.test.ts`: "status follows the work".

### DEL-12 · Survives a restart
After a restart each babysitter carries on from the stage it was in.
- State is in SQLite (`<data>/babysitter.db`). A stage that was running starts its rounds again.
- Verified by `tests/pipeline.test.ts`: "a restart resumes the stage".

### DEL-13 · Pull requests on GitHub, or a local repo
A target repo is either on GitHub (pull requests through `gh`) or a local git repo where a pull request is a branch.
- Repo config: `{ "name", "github": "owner/name" }` or `{ "name", "path": "/local/repo" }`.
- Verified by `tests/pipeline.test.ts` (local forge).

### DEL-14 · A fake mode to try it without spending
`--fake` runs every agent as a scripted stand-in, so the whole flow can be seen without calling Claude.
- Verified by every pipeline test.

## Out of scope

- Intents that span several repos.
- What happens after a rollback beyond telling the owner.
- The ongoing agents (refactoring, telemetry, logs and monitoring, on-call): next.
- Team logins.

## Decisions

- Agents run through the Claude Agent SDK; the builder runs in the SDK's sandbox with `acceptEdits`.
- The rounds stay off GitHub (only the final report is posted) so a public repo shows no agent chatter.
