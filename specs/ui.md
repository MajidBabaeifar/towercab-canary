# UI

Status: Live
Prefix: UI

## Purpose

One screen shows every item, who has to act, and a live terminal of the chosen session. It opens in
the tcb desktop app or in a browser.

## Requirements

### UI-1 · Layout

The page is a resizable sidebar on the left and, on the right, a one-line header over a terminal.

- Verified by: `manual: open serve URL; drag the sidebar edge`

### UI-2 · Sidebar

The sidebar lists items by section, and each row says where the item is and why.

- Four sections with counts; Done collapsed. Your move and the working sections are sorted oldest
  first (time in the current stage), Done newest first. Done leaves out items cancelled or dropped
  more than a day ago until you click `show older` (CLI-13).
- A row has two lines and a thin progress strip: (1) state glyph, the item's key in mono, its
  title, time in the stage; (2) the stage title, `n/max` when the stage was entered more than once,
  then the reason. The stage is never part of the name.
- A red banner when the workflow file is invalid (the last valid version keeps running).
- Verified by: `api: state lists sections and invalid banner`

### UI-3 · Creating from the sidebar

A field at the bottom creates an item from one line.

- `[<level>] [<KEY>] <title>`, for example `a2 PBE-65 orders paging`.
- Verified by: `cli: create line parses level, key and title`

### UI-4 · Header

The header says what the item is; when it is your move, the box under it (UI-11) says what needs
you.

- Header: key, title, route title, stage title (with visit count), autonomy chip, the command mode
  chip (ENG-18), and a `⋯` menu for operator actions (resume, go to stage, rerun a step, set
  autonomy, escalate, note, cancel).
- Choices keep labels that say where they lead (`Rework → Build`, `Write plan`, `Start over`); the
  coordinator reads them with `tcb_item` and uses them when it asks you.
- Verified by: `explain: a decision says why the item is there and where each choice leads`

### UI-5 · Session tabs and the terminal

Each agent of the item has a tab; the coordinator's shows its real terminal, which you type into.

- Tabs: Outputs, the coordinator, then the latest session of each step agent and helper, each with
  its state glyph. A step agent's or helper's tab opens on its outputs (UI-14). Scripts, checks and
  polls open from Outputs (or a deep link) as read-only replays. When a decision is open the item
  opens on Outputs, otherwise on the coordinator.
- The terminal fills the pane. A thin line above it names the session, adapter and permission mode.
- tcb never prints its own text into the terminal: an asleep, crashed or ended session shows an
  overlay bar (with Wake or Restart). Typing wakes a hibernated agent.
- A terminal open in several places at once (the app and `tcb attach`, say) takes the smallest
  columns and rows among them, so it reads well in each; when one closes, it grows back.
- Verified by: `manual: type in a coordinator terminal`, `manual: wake an asleep coordinator`,
  `server: a terminal open twice fits the smaller viewer`

### UI-6 · Shortcuts

Keyboard shortcuts move between items and sessions.

- Ctrl+Shift+Y next Your move; Ctrl+Shift+Up/Down previous/next row;
  Ctrl+Shift+O outputs; Ctrl+Shift+0 coordinator; Ctrl+Shift+1..9 agent tabs. A footer lists them.
- Verified by: `manual: shortcuts`

### UI-7 · Deep links and title

Links open a session directly, and the tab title counts items waiting on you.

- `#/<item>`, `#/<item>/outputs`, `#/<item>/<session>`, `#/<item>/<session>/terminal` (an agent's
  live terminal, UI-14). Title `(n) tcb`.
- Verified by: `manual: deep link and title`

### UI-8 · Outputs

What the item's agents and scripts produced is readable without opening a terminal.

- The Outputs tab shows the workspace changes (`git diff --stat` against the base branch, with the
  full diff on demand) and the step runs grouped by stage entry, newest first; the two latest
  entries are open, older ones collapse to one line.
- Each run is a card: step, stage, actor, try, when (UI-15), a status pill (done, failed, or its
  outcome), what it meant for the item (UI-15), a verdict as a PASS/FAIL pill with its notes, a
  report's summary with its other fields as a table, a raw JSON toggle, and open terminal.
- Under the runs, the item's questions and answers (UI-13).
- Verified by: `manual: read a verdict and a report on Outputs`

### UI-9 · State glyphs

One glyph vocabulary for items and sessions shows who has to act.

- ● needs you (amber), ◐ working (blue, pulsing), ○ waiting or idle, ✓ done, ☾ asleep, ✕ crashed.
  A session needs you when its terminal shows one of its adapter's prompt patterns (AGT-2).
- Verified by: `sessions: a waiting Claude prompt is detected even without spaces`

### UI-10 · Desktop app

`tcb app` opens the UI in its own window, where every key reaches the terminal.

- An Electron window (`desktop/main.mjs`; `electron` is an optional dependency) around the same
  page. It starts the server first when none runs (as `tcb start`). It has no menu, so keys such as
  Ctrl+W, Ctrl+T and Ctrl+R reach the focused terminal instead of a browser.
- It only shows tcb's own local address; any other link opens in the system browser. No Node in the
  page (context isolation, no node integration).
- When an item newly needs you, the app shows a system notification (the browser page does too,
  once notifications are allowed).
- Verified by: `desktop: the window keeps to tcb's own address`, `manual: tcb app opens and a terminal gets Ctrl+W`

### UI-11 · The box only says what's wrong

When an item needs you, a box at the top says what needs you and which agent it concerns, and
links to the coordinator; it has nothing to answer with.

- The server computes the box as `attention: {what, who, why, session}` in the item view
  (`attentionOf`), in this order: `Blocked` with the reason; an agent or the coordinator stopped at
  a prompt in its terminal (UI-9); `<stage title>: approve?`; `<stage title>: where next?`; a
  proposal (who proposed it); a finished agent to release; an agent's question that reached you
  (AGT-5); the coordinator's own question; otherwise the section's reason. `who` names the agent:
  the step whose result brought the item here, the asking or waiting agent, or the coordinator.
  `why` is the context: the prompt, or the stage it came from, its outcome and what that step said.
- The page shows `what`, `concerns <who>`, `why` and one link, "Answer in the coordinator →", which
  opens the coordinator's tab. When an agent waits at a prompt the box also links to watch its
  terminal. It has no buttons for choices and no text field. Operator actions stay in the
  header's `⋯` menu.
- You answer by telling the coordinator, which settles the decision with `tcb_decide` or passes the
  answer on with `tcb_message` (AGT-7).
- Verified by: `coordinator: a relayed answer closes the question, is recorded and clears the box`,
  `explain: an output says what it meant for the item`

### UI-12 · The box goes away once you have answered

As soon as you answer through the coordinator and it passes the answer on, the box goes away.

- The box shows only what is still open. An agent's question closes when the coordinator sends
  that agent a `tcb_message`; an approval, person step, proposal or held agent closes when the
  coordinator calls `tcb_decide` with your words; the coordinator's own question (`item.ask`)
  clears when you send a line in the coordinator's terminal; a prompt in an agent's terminal
  clears when it leaves the screen. The page reloads on every change.
- Verified by: `coordinator: a relayed answer closes the question, is recorded and clears the box`,
  `coordinator: tcb_decide settles an approval with the owner's words`

### UI-13 · You talk only to the coordinator

The coordinator's terminal is the only one you type into; it passes your answers on to the other
agents and records them in the item's history.

- On an item with a coordinator, the page attaches every other session watch-only: the server
  ignores its keystrokes. `tcb attach` from a shell still reaches any session (it sends
  `direct: true`), and without a coordinator every agent takes input as before.
- What the coordinator passes on with `tcb_message` (or settles with `tcb_decide`) is stored as a
  `relayed` event `{from, to, text}`. The item view lists questions and relayed messages as
  `messages`, shown on Outputs and on each agent's tab. A coordinator's message to a step agent
  also counts as the owner talking to it for `talk: required`.
- Verified by: `server: the page cannot type into a step agent`,
  `coordinator: a relayed answer closes the question, is recorded and clears the box`

### UI-14 · Other agents show their outputs first

An agent's tab opens on what it produced, in readable form; its live terminal is one small link
away, with a note that what you type there would not reach the coordinator.

- A step agent's or helper's tab shows its name, state, actor, permission and command mode; its
  latest question with the answer passed on; its runs as Outputs cards (UI-8), newest first; and
  its questions and answers.
- An "open terminal" link opens `#/<item>/<session>/terminal`: the live terminal, watch only, under
  a note that you cannot type to the agent here because the coordinator would not see it, so you
  answer through the coordinator. A "← outputs" link goes back.
- Verified by: `manual: open a step agent's tab, read its outputs, open its terminal`

### UI-15 · Outputs explain themselves

Each output says which step produced it, when, and what it meant for the item.

- A run card's line reads `<stage title> (visit n) · <actor> · try n · finished 5m ago, took 12m`
  (or `started … ago`). Under it, one sentence from the server (`runMeaning`): what the step did
  (`It finished`, `It gave the verdict fail`, `It ended with question`, `It failed (…)`) and what
  followed (`so the item went to Review`, `so tcb tried it again`, `Build ran again`, `the item was
  done`, `Build is still open`, or a later operator move with its reason). A running step says
  `Still running; <stage> goes on when it finishes.`
- The Outputs tab starts with one line saying what it shows.
- Verified by: `explain: an output says what it meant for the item`
