# Towercab

Your software factory: a babysitter agent walks each intent to production.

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
A babysitter's chat is split into chapters by stage and links every builder and verifier round and every pull
request. You talk only to babysitters; builder and verifier chats show their whole session, read-only.

## An existing intents repo

Intents written for the earlier Towercab (`intents/<id>-<slug>/intent.md` with `u`, `i`, `a`, `stage`…) are read
as they are. One that was already under way shows where it stands, with its pull requests, and waits until you say
**start**. Set `"hold": true` to make every intent wait for that.

## Run it

```bash
npm ci && npm run build
cp towercab.example.json towercab.config.json   # then edit it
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
