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

### UI-4 · Header and decision card

The header says what the item is; when it is your move, a card under it says what is asked, why
the item is there, and offers every choice as a button.

- Header: key, title, route title, stage title (with visit count), autonomy chip, and a `⋯` menu for
  operator actions (resume, go to stage, rerun a step, set autonomy, escalate, note, cancel).
- Card: the question (`<stage title>: approve?`, `<stage title>: where next?`, `Blocked`, a
  proposal, a finished agent to release, an agent's question, or an agent waiting at a prompt in
  its terminal, which comes first), the context (the stage it came from, its outcome and what that
  step said: report summary, verdict notes or question), and buttons labelled with where each
  choice leads (`Rework → Build`, `Write plan`, `Start over`). A choice that needs a comment opens an
  inline field. A field on the card sends a message to the coordinator.
- Verified by: `explain: a decision says why the item is there and where each choice leads`,
  `manual: approve and rework from the card`

### UI-5 · Session tabs and the terminal

Each agent of the item has a tab showing its real terminal, which you can type into.

- Tabs: Outputs, the coordinator, then the latest session of each step agent and helper, each with
  its state glyph. Scripts, checks and polls open from Outputs (or a deep link) as read-only
  replays. When a decision is open the item opens on Outputs, otherwise on the coordinator.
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

- `#/<item>`, `#/<item>/outputs`, `#/<item>/<session>`. Title `(n) tcb`.
- Verified by: `manual: deep link and title`

### UI-8 · Outputs

What the item's agents and scripts produced is readable without opening a terminal.

- The Outputs tab shows the workspace changes (`git diff --stat` against the base branch, with the
  full diff on demand) and the step runs grouped by stage entry, newest first; the two latest
  entries are open, older ones collapse to one line.
- Each run is a card: step, actor, try, duration, a status pill (done, failed, or its outcome), a
  verdict as a PASS/FAIL pill with its notes, a report's summary with its other fields as a table,
  a raw JSON toggle, and Open terminal.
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
