# Chat: the page

**Status:** Built: CHAT-1..7 · **Prefix:** CHAT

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

## Out of scope

- An adjustable layout.
- Team members.

## Decisions

- assistant-ui (MIT) for the chat; the tree is our own.
