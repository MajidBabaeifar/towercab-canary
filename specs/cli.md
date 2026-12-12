# CLI

Status: Draft
Prefix: CLI

## Purpose

`wf` runs the server and does everything the UI does from a shell.

## Requirements

### CLI-1 · Shape and exit codes

Every command shares the same global options and exit codes.

- `wf [--home dir] [--json] <command>`. Exit 0 ok, 1 server error, 2 usage, 3 no server running.
- Verified by: `cli: usage error exits 2`, `cli: no server exits 3`

### CLI-2 · Commands

The CLI covers serving, checking, listing, creating, attaching and deciding.

- `serve [--port] [--open] [--time-scale f] [--adapter-override a=mock] [--workflow f]`,
  `validate [--workflow f]`, `reload`, `status`, `items [--section] [--stage] [--status]`,
  `show <item>`, `create --title T [...]` / `create --line "a3 KEY title"`, `load <source> [--repo p]`,
  `attach <item|session|global> [--child step] [--ro]` (Ctrl-] detaches),
  `send <target> "text" [--child step] [--no-submit]`, `approve`, `reject --comment`,
  `decide <choice>`, `done`, `op <item> <action> ... --reason r`, `log <item> [-f]`,
  `diff <item> [--attempt] [--stat]`, `purge <item> --yes`, `mcp` (stdio MCP server for agents).
- `serve` prints `http://127.0.0.1:<port>/?token=<t>`; default port 7420.
- Verified by: `cli: serve, create, items and approve end to end`
