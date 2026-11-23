# Chat: the page

**Status:** Built: CHAT-1..11 · **Prefix:** CHAT

## Purpose

One page where the owner sees at a glance what waits on them, opens an intent's babysitter as a chat,
and catches up on what it is about without reading the history.

## Requirements

### CHAT-1 · A tree on the left, like a file explorer
The sidebar is a foldable tree: repo, then status section, then babysitter, then its sub-agents.
- Sections in order: 👉 Waiting on you, 🤖 Working, 💤 Waiting, ✅ Done. Empty sections are hidden.
  Folded nodes are remembered in the browser.
- Verified by `tests/tree.test.ts`: "groups by repo and status".

### CHAT-2 · The status at one look
Each babysitter row starts with its status emoji and its 2–3 word title.
- Sub-agent rows show their role, stage and round (`builder · spec · r2`) and their own emoji.
- Verified by `tests/tree.test.ts`.

### CHAT-3 · The chat
Opening a babysitter shows its conversation and a box to write to it; the owner talks only to babysitters.
- Built on assistant-ui's thread and composer primitives. Sub-agents open read-only: their prompts,
  answers and tool calls.

### CHAT-4 · The header tells the owner where things stand
Above every chat: the short title, the repo, the kind, the autonomy, the stage track with the current
stage marked, the next step, and the progress (round, pull request links, verdict).
- Stage track: intent → spec → plan → build & MR → deploy → watch → done / rollback.

### CHAT-5 · Approve from the header
When a babysitter waits at a gate, the header has an Approve button next to the pull request link.

### CHAT-6 · Live
The page updates as agents work, without a reload.
- Server-sent events on `/api/events`; the client refetches what changed.

### CHAT-7 · Local only
The page is served on 127.0.0.1 only, with no login.

### CHAT-8 · Chapters
A chat is split into chapters, so the owner can tell what happened at each stage and jump to it.
- A babysitter's messages carry the stage they were written in (Intent, Spec, Plan, Build & MR, Deploy, Watch,
  Done); a builder's or verifier's carry their round (Round 1, Round 2…). A divider starts each chapter, and a
  list at the top right jumps to them. A chapter met again (after the owner asked for changes) is numbered.
- Verified by `tests/chat.test.ts`: "chat: babysitter messages fall in stage chapters, sub-agent messages in rounds".

### CHAT-9 · The babysitter's chat links to its agents and pull requests
Each time a builder or verifier works, and each time a pull request opens or merges, the babysitter says so with a link.
- A message's `ref` is `{ kind: "agent" | "pr", id, label }`; it shows as a card: "Open chat →" for an agent,
  "GitHub ↗" for a GitHub pull request, "Open →" for a local one.
- Verified by `tests/chat.test.ts`: "chat: the babysitter links each builder, verifier round and pull request".

### CHAT-10 · A sub-agent's chat is its whole session
Opening a builder or verifier shows its own session: every prompt Towercab sent, every message, and every tool
call with what the tool answered. It looks unlike a babysitter's chat (a banner says whose it is) and is read-only.
- Tool answers are kept up to 4000 characters.
- Verified by `tests/chat.test.ts`: "chat: a sub-agent's tool calls keep what they answered".

### CHAT-11 · A local pull request has its own page
In a local repo there is no GitHub page, so Towercab shows the pull request itself: title, state, branch, the
verifier's report and the diff.
- `GET /api/pr/<repo>/<num>`; the page route is `#/pr/<repo>/<num>`. The record is kept in `<data>/prs/<repo>/<num>.json`.
- Verified by `tests/chat.test.ts`: "chat: a local pull request keeps its diff and the verifier's report".

## Out of scope

- An adjustable layout.
- Team members.

## Decisions

- assistant-ui (MIT) for the chat; the tree is our own.
