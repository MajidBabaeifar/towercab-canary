# tcb

tcb is a local workflow manager for AI-assisted software delivery. A YAML file defines the stages a
work item goes through; tcb runs the agents, scripts and person decisions for each item and shows
everything in a desktop app (or a browser page). It also runs headless: any shell or Claude Code
session can see and steer it with the `tcb` command.

It runs locally for one person: the server binds to 127.0.0.1 and needs a per-launch token. Agents
cannot push, fetch or call remote tools, except the actors the workflow file marks with
`push: true`, which may push and use `gh` so a flow can take a pull request to merged. MIT licence.
Needs Node ≥ 24.

This repository used to hold Towercab. It now starts from the tcb spec as the base; Towercab's
features come back one at a time, each as new spec rows in [`specs/`](specs/README.md).

## Try it

```sh
npm install
npm run build   # bundles the UI into ui/dist
npm link        # puts the tcb command on your PATH (npm unlink -g tcb removes it)
```

Without `npm link`, write `node src/cli/tcb.ts` wherever this README says `tcb`.

To see the demo flow with mock agents, in a desktop window:

```sh
node examples/delivery/tools/make-demo-repo.mjs   # throwaway git repo for the demo
tcb --home examples/delivery app --adapter-override '*=mock' --time-scale 20
tcb --home examples/delivery load tracker         # loads the 23 demo tickets (4 refused, with reasons)
```

- `app` starts the server in the background and opens the desktop app, where keys like Ctrl+W reach
  the terminal instead of the window. `tcb --home examples/delivery stop` stops the server.
- `serve` instead runs the server in the foreground and prints `http://127.0.0.1:<port>/?token=<t>`
  to open in a browser. The default port is 7420.
- `--adapter-override '*=mock'` runs every agent as a mock, so nothing calls a real model.
  `--time-scale 20` makes every workflow duration 20 times shorter.
- `--home` is the folder with the workflow file; tcb keeps its database, logs and worktrees in
  its `run/` folder. To start over: stop, delete `run/`, and run `make-demo-repo.mjs` again.
- `tcb validate` checks a workflow file without starting a server.
- `examples/github/` is a flow that builds, reviews, opens a pull request, follows CI and merges.

## Headless, and from a Claude session

`tcb start` runs the server in the background and `tcb stop` stops it. Everything the UI does is a
command: `tcb items`, `tcb show WI-3`, `tcb screen WI-3` (what an agent's terminal shows),
`tcb wait --for your_move`, `tcb approve WI-3`, `tcb send WI-3 "text"`. `tcb skill install` writes
`tcb guide` as a Claude Code skill, so a plain Claude session on the machine can drive tcb when you
ask it to.

## How it works

| Term | Meaning |
|---|---|
| Work item | One unit of work (`WI-<n>`). Statuses: active, blocked, done, dropped, cancelled. |
| Workflow (route) | An ordered line of stages; each item picks one when it is created. |
| Stage | Runs its steps in order, then its gate, then follows an edge based on the outcome. |
| Step | An agent, a script, a person, parallel actors, or a polling wait. |
| Gate | Conditions after the steps: check, verdict, any, approval. |
| Coordinator | One supervising agent per item. Across items you use the CLI (or a Claude session using it). |
| Autonomy level | Defined in the file with a description and the approvals it passes on its own. |

Every item sits in one section of the sidebar, which says who has to act: 🫵 Your move,
🤖 Agent working, 💤 Waiting or ✅ Done. The full behaviour is in [`specs/`](specs/README.md).

## Layout

- `src/config/`: reading and validating `workflow.yaml` (errors carry `file:line:col`).
- `src/engine/`: the engine (stages, steps, gates, edges), operator actions and sections, sources,
  the coordinator hub and its MCP tools.
- `src/server/`: the local HTTP + WebSocket API. `src/cli/`: the `tcb` command. `ui/`: the Preact page.
  `desktop/`: the Electron window of `tcb app`.
- `examples/delivery/`: spec, plan and build with verifier loops and person gates G1–G3.

## Checks

```sh
npm run typecheck
npm test          # unit and integration tests
npm run test:e2e  # all delivery fixtures driven to their end with mock agents
```
