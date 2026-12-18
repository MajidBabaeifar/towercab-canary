# tcb

tcb is a general builder of AI-native workflows. You write your own flow in one YAML file: the
stages a task goes through, which AI agents, scripts and people do each step, and where it waits
for you. tcb runs it, comes to you only when it needs you, and lets you open any task to see its
stages and its agents' live terminals. It runs in a desktop app or headless, so any shell or Claude
Code session can drive it with the `tcb` command.

It runs on one machine for one person. By default agents cannot push, use the network or see
secrets; the flow file opens each of these per agent, up to fully open. tcb gets repositories from
GitHub itself (using your `gh` sign-in) and gives every task its own worktree. A ticket that lacks
what the flow needs is interviewed first. MIT licence. Needs Node ≥ 24.

## tcb and your flow

tcb is the engine; each user brings the work: their flow file, the prompts and scripts their steps
run, and plugins that bring in tickets from their tracker. tcb ships no tracker and no house flow of
its own. [`examples/delivery/`](examples/delivery) is a demo flow to learn from; your own flow
belongs in your own repository. [`specs/README.md`](specs/README.md) says how to tell which side a
change belongs to.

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
- `tcb doctor` checks that the machine is ready (Node, git, `claude`, `gh` sign-in, `tcb` on PATH,
  the workflow file, the server) and says what to do about anything missing. It changes nothing.

## Headless, and from a Claude session

`tcb start` runs the server in the background, `tcb stop` stops it and `tcb restart` starts it again on the same port with the same options. Everything the UI does is a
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
| Coordinator | One supervising agent per item, and the only terminal you type into: it asks you what agents need and passes your answers on. Across items you use the CLI (or a Claude session using it). |
| Autonomy level | Defined in the file with a description and the approvals it passes on its own. |
| Needs, interview | What a stage needs from a ticket; tcb's interview asks for anything missing before work starts. |
| Repository | A name from the flow, `github:owner/name`, or a folder. tcb clones remotes into its cache and fetches before each task. |

Every item sits in one section of the sidebar, which says who has to act: 🫵 Your move,
🤖 Agent working, 💤 Waiting or ✅ Done. The full behaviour is in [`specs/`](specs/README.md).

## Layout

- `src/config/`: reading and validating `workflow.yaml` (errors carry `file:line:col`).
- `src/engine/`: the engine (stages, steps, gates, edges), operator actions and sections, sources,
  the coordinator hub and its MCP tools. `src/repos.ts`: repositories, hosts and the clone cache.
- `src/server/`: the local HTTP + WebSocket API. `src/cli/`: the `tcb` command. `ui/`: the Preact page.
  `desktop/`: the Electron window of `tcb app`.
- `examples/delivery/`: spec, plan and build with verifier loops and person gates G1–G3.

## Checks

```sh
npm run typecheck
npm test          # unit and integration tests
npm run test:e2e  # all delivery fixtures driven to their end with mock agents
```
