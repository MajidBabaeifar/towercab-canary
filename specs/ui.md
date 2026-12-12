# UI

Status: Draft
Prefix: UI

## Purpose

One browser screen shows every item, who has to act, and a live terminal of the chosen session.

## Requirements

### UI-1 · Layout

The page is a resizable sidebar on the left and, on the right, a one-line header over a terminal.

- Verified by: `manual: open serve URL; drag the sidebar edge`

### UI-2 · Sidebar

The sidebar lists items by section, with the global agent pinned on top.

- Four sections with counts; Done collapsed. Rows: status dot, name, segmented route bar. A red
  banner when the workflow file is invalid.
- Verified by: `api: state lists sections and invalid banner`

### UI-3 · Creating from the sidebar

A field at the bottom creates an item from one line.

- `[<level>] [<KEY>] <title>`, for example `a2 PBE-65 orders paging`.
- Verified by: `cli: create line parses level, key and title`

### UI-4 · Header

The header names the item and, when it's your move, gives the reason and the controls.

- Approve, Rework with comment, more choices, Decide menu, Done, Confirm/Dismiss for proposals; a
  session switcher when the item has child sessions.
- Verified by: `manual: approve an approval from the header`

### UI-5 · Terminal

The terminal is live and you can type into it.

- Typing wakes a hibernated agent. Checks, polls and scripts are read-only replays.
- Verified by: `manual: type in a coordinator terminal`

### UI-6 · Shortcuts

Keyboard shortcuts move between items and sessions.

- Ctrl+Shift+Y next Your move; Ctrl+Shift+Up/Down previous/next row; Ctrl+Shift+G global;
  Ctrl+Shift+0 coordinator; Ctrl+Shift+1..9 child sessions.
- Verified by: `manual: shortcuts`

### UI-7 · Deep links and title

Links open a session directly, and the tab title counts items waiting on you.

- `#/<item>`, `#/<item>/<child>`, `#/global`. Title `(n) wf`.
- Verified by: `manual: deep link and title`
