# Babysitter

A personal assistant that walks your intents to production with agents.

Merge an intent into your intents repo and it gets a **babysitter**: one agent that takes it through
spec → plan → build & merge request → deploy → watch → done (or rollback). The babysitter does no work
itself. At each of spec, plan and build it starts a **builder** and a **verifier**, which go up to three
rounds between themselves before you see anything. Then one pull request goes up with one verifier report.

## Gates and autonomy

| Gate | What passes |
| --- | --- |
| 0 | You merge the intent into the intents repo (always you) |
| 1 | The spec PR is merged |
| 2 | The plan PR is merged |
| 3 | The code PR is merged and deploys |

An intent at `a1`, `a2` or `a3` stops for you at that gate (and at every gate after it). `a4` never
stops, unless the verifier still objects after three rounds. Deploy, watch and rollback always run by
themselves.

## The page

The sidebar is a tree: repo, then status, then each babysitter with its builders and verifiers.

- 👉 waits for you
- 🤖 agents are working
- 💤 waits on something else
- ✅ done

Above each chat you see the stage, the repo, the 2–3 word title, the next step and the pull requests.
You talk only to babysitters; builder and verifier chats are read-only.

## Run it

```bash
npm ci && npm run build
cp babysitter.example.json babysitter.config.json   # then edit it
npm start                                            # http://127.0.0.1:4317
```

To try it without spending, use the demo world and the fake agents:

```bash
scripts/demo.sh && npm run start:fake -- --config .data/demo/config.json
```

The intent format and the config are described in [specs/delivery.md](specs/delivery.md).
Agents run through the [Claude Agent SDK](https://code.claude.com/docs/en/agent-sdk). The chat is
built on [assistant-ui](https://www.assistant-ui.com).

## Checks

```bash
npm run check   # tsc + vitest
```
