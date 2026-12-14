# Specs

These files say what tcb does. They are the source of truth: the code follows them, and a behaviour
change starts here, in the same commit as the code.

The base is the note *wf: short spec (as implemented)* ([docs/base-note.md](../docs/base-note.md)), with wf renamed to tcb. Features taken over from Towercab are added
one by one, each as new rows in these files.

## How a requirement is written

Each requirement is a `### <ID> · <name>` heading, one plain sentence a person can follow, then the
technical detail and how it is verified. IDs are never reused; a dropped row says `Removed: <why>`.
`Verified by` names test titles in `tests/` (exact `test(...)` names), a command, or `manual`.

Status line: `Draft` = agreed, not built. `Live: <IDs>` lists the built rows.

## Areas

| Spec | Prefix | Covers |
|---|---|---|
| [workflow.md](workflow.md) | WF | The workflow YAML: keys, sources, actors, routes, stages, steps, gates, edges, expressions, validation |
| [engine.md](engine.md) | ENG | Items, stage runs, failures, workspaces, admission, timers, versions, restart, sections, operator actions |
| [agents.md](agents.md) | AGT | Sessions and adapters, the coordinator, MCP tools, the owner's-word rule |
| [ui.md](ui.md) | UI | The page (desktop app or browser): sidebar, header, terminal, shortcuts, deep links |
| [cli.md](cli.md) | CLI | The `tcb` command |
| [safety.md](safety.md) | SAF | Local-only server, token, pushing only where allowed, no remote tools, env filtering |
| [delivery.md](delivery.md) | DEL | The delivery example in `examples/delivery` |
