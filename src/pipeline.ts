// DEL-2..12: the delegators. Each walks one intent from spec to production, starting a builder and a
// verifier at each work stage and stopping at the gates its autonomy leaves to the owner.

import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { fallbackShort, type OwnTool, type Runner, type RunSpec } from "./agents.ts";
import type { Config, RepoConfig } from "./config.ts";
import type { Db } from "./db.ts";
import { Locks, sh } from "./exec.ts";
import type { Forge } from "./forge.ts";
import type { Intent, IntentSource } from "./intents.ts";
import { type ConnectorCatalog, findConnector } from "./connectors.ts";
import { type GitHubReader, parsePrUrl } from "./github.ts";
import { intentId } from "./mapper.ts";
import {
  type Agent,
  type Delegator,
  type MessageRef,
  type Task,
  GATE_OF,
  NEXT_OF,
  needsOwner,
  type Role,
  STAGE_LABEL,
  type WorkStage,
  WORK_STAGES,
} from "./types.ts";

const WORD: Record<WorkStage, string> = { spec: "spec", plan: "plan", build: "code" };

export const VERDICT_SCHEMA = {
  type: "object",
  properties: {
    verdict: { type: "string", enum: ["pass", "changes"] },
    findings: { type: "string" },
    report: { type: "string" },
  },
  required: ["verdict", "findings", "report"],
  additionalProperties: false,
};

const BUILDER_SYSTEM = `You are the builder for one stage of one intent. You work only in the current folder, a git
worktree of the target repo on its own branch. Leave your changes in the folder; Towercab commits and
opens the pull request. A verifier checks your work and may send findings back; fix them all.`;

const VERIFIER_SYSTEM = `You are the verifier. You check the builder's work against the intent, before any person looks.
Read the change with \`git diff origin/BASE...HEAD\` and the files it touches. Pass it only when it fully and
correctly serves the intent; otherwise give concrete findings the builder can act on. Do not change files.
"report" is for the owner: what you checked over all rounds so far, what changed between rounds, and your verdict.`;

const TASK_SYSTEM = `You are a builder in Towercab, doing one task the owner asked for. You work in the current
folder, a git worktree of the repo on its own branch: leave file changes here; Towercab commits them and opens the
pull request. When the task is a GitHub setting (a ruleset, branch protection, a label), make it with \`gh\`
and say exactly what you changed. A verifier checks your work and may send findings back; fix them all.`;

const DELEGATOR_SYSTEM = `You are a delegator in Towercab, the owner's software factory. You walk one intent to
production: spec, plan, build and merge request, deploy, watch. You talk with the owner: tell them where things
stand in a few plain sentences, answer their questions, and act on their decisions with your tools.

You do no work yourself and read nothing yourself. To find something out (a pull request's checks, a CI log, a
workflow, a ruleset, code, the web), ask the investigator with investigate: a full question, with what you already
know. It reads anything and changes nothing, and it remembers earlier questions on this intent. Never guess; ask it.

To change something you delegate. The intent's own stages go through start, approve_gate and request_changes; a
pull request's CI through fix_ci; anything else, in any configured repo (a workflow, a fix on main, a GitHub setting
such as a ruleset, which the builder changes with \`gh\`), through delegate, with a complete brief of what to do and
why. A delegated task opens its own pull request when it changes files; merge_task merges it when the owner says
so. Only start, approve, request changes, fix CI, delegate or merge when the owner clearly asks for it, and say
first what you will hand over. Each message from the owner ends with the current state; trust it over your memory.`;

const INVESTIGATOR_SYSTEM = `You are the investigator in Towercab. The delegator of one intent asks you questions; you
find the answers and report them plainly, with the evidence (commands, links, file lines) so the owner can check.
You may read anything: files anywhere, GitHub through \`gh\` (pull requests, checks, logs, workflows, rulesets,
settings), git and the web. Towercab's clones of the configured repos are under REPOS. You change nothing: commands
that change things are refused. When something should change, say exactly what and where, so a builder can do it.`;

function stagePrompt(stage: WorkStage, intent: Intent, id: string): string {
  const what = {
    spec: `Write the spec for this intent under specs/ in this repo, following the repo's own conventions
(specs/README.md if there is one). Each requirement is one plain sentence a person can follow, then its detail
and how it is verified. Change no code.`,
    plan: `The spec for this intent is merged. Write the plan to plans/${id}.md: the steps in order, the files each
step changes, the tests it adds or changes, and how the change is delivered. Change no code.`,
    build: `The spec and the plan (plans/${id}.md) are merged. Implement them, with tests, and run the repo's checks
until they pass.`,
  }[stage];
  return `${what}\n\n# The intent: ${intent.title}\n\n${intent.body}`;
}

export interface FactoryDeps {
  db: Db;
  cfg: Config;
  forge: Forge;
  runner: Runner;
  intents: IntentSource;
  /** DEL-24: the owner's claude.ai connectors, given tool by tool. */
  catalog?: ConnectorCatalog;
  /** DEL-18: what the delegator reads on GitHub. */
  github?: GitHubReader;
  now?: () => number;
  log?: (line: string) => void;
}

export class Factory {
  private running = new Map<string, Promise<void>>();
  /** Short titles are made one at a time. */
  naming: Promise<void> = Promise.resolve();
  private chats = new Locks();
  /** One question at a time per investigator. */
  private asks = new Locks();
  private lastSync = 0;
  private ticking = false;
  private now: () => number;
  private log: (line: string) => void;

  private d: FactoryDeps;
  constructor(d: FactoryDeps) {
    this.d = d;
    this.now = d.now ?? Date.now;
    this.log = d.log ?? (() => {});
  }

  private repoOf(b: Delegator): RepoConfig {
    const r = this.d.cfg.repos.find((x) => x.name === b.repo);
    if (!r) throw new Error(`The repo "${b.repo}" is not in the config.`);
    return r;
  }

  /** Waits until nothing runs (tests). */
  async settle(): Promise<void> {
    while (this.running.size) await Promise.all([...this.running.values()]);
  }

  /** One pass: read new intents, then move every delegator that can move. */
  async tick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      if (this.now() - this.lastSync >= this.d.cfg.pollSeconds * 1000) {
        this.lastSync = this.now();
        await this.syncIntents().catch((e: Error) => this.log(`intents: ${e.message}`));
      }
      for (const b of this.d.db.delegators()) this.step(b);
    } finally {
      this.ticking = false;
    }
  }

  /** DEL-2: every intent merged on main gets one delegator, once. */
  async syncIntents(): Promise<void> {
    const { db, cfg, intents } = this.d;
    const paths = await intents.sync();
    const first = db.meta("synced") === null;
    for (const p of paths) {
      if (db.seen(p)) continue;
      db.markSeen(p, this.now());
      if (first && !cfg.startExisting) continue;
      const intent = await intents.read(p);
      if (intent) this.create(intent);
    }
    db.setMeta("synced", String(this.now()));
  }

  create(intent: Intent): Delegator {
    const base = intentId(intent.path).replace(/[^\w-]/g, "-").slice(0, 60);
    let id = base;
    for (let n = 2; this.d.db.delegator(id); n++) id = `${base}-${n}`;
    const now = this.now();
    const im = intent.imported;
    const held = Boolean(this.d.cfg.hold || (im && im.stage !== "intent" && im.stage !== "done"));
    const b: Delegator = {
      id,
      intent_path: intent.path,
      repo: intent.repo,
      title: intent.title,
      short: intent.short || fallbackShort(intent.title, intent.repo),
      kind: intent.kind,
      autonomy: intent.autonomy,
      stage: im?.stage ?? "intent",
      status: "working",
      gate: "none",
      next: "Starting the spec",
      session: null,
      prs: im?.prs ?? {},
      tasks: [],
      feedback: null,
      watch_until: null,
      watch_next: null,
      note: null,
      held: held ? 1 : 0,
      created: now,
      updated: now,
    };
    if (im?.stage === "done") Object.assign(b, { status: "done", next: im.closed ? "Dropped" : "Nothing left to do", held: 0 });
    else if (im?.waiting) Object.assign(b, { status: "owner", gate: im.atGate ? "waiting" : "none", next: `The earlier Towercab asked you to: ${im.waiting}` });
    else if (held) Object.assign(b, { status: "waiting", next: im?.parked ? `Parked (priority ${im.priority}). Tell me to start it` : "Say start and I'll take it from here" });
    this.d.db.insertDelegator(b);
    const where = b.stage === "intent" ? "" : ` It was already at the ${STAGE_LABEL[b.stage].toLowerCase()} in the earlier Towercab.`;
    const prs = Object.entries(b.prs).map(([st, p]) => ({ kind: "pr" as const, id: p.url, label: `${STAGE_LABEL[st as WorkStage]} #${p.num}` }));
    this.say(b.id, `I picked up "${intent.title}" for ${intent.repo} at autonomy a${intent.autonomy}. ${this.stopsText(intent.autonomy)}${where}`, null, "Intent");
    for (const r of prs) this.say(b.id, `${r.label} was opened earlier.`, r, "Intent");
    if (im?.waiting) this.say(b.id, `It is waiting for you: ${im.waiting}.${b.gate === "waiting" ? " Approve it here, or tell me what to change." : ""}${held ? " I'll do nothing else until you tell me to start." : ""}`, null, "Intent");
    else if (held && b.status !== "done") this.say(b.id, im?.parked ? `You parked it (priority ${im.priority}). Say start when you want it built.` : "I'm holding it: say start and I'll take it from here.", null, "Intent");
    this.log(`${id}: picked up`);
    if (!intent.short) this.nameIt(id, intent.title);
    return b;
  }

  /** DEL-17: a 2–3 word title from the title model, in the background; the first words stand in. */
  private nameIt(id: string, title: string) {
    const r = this.d.runner;
    if (!r.shortTitle) return;
    this.naming = this.naming
      .then(() => r.shortTitle!(title, this.d.cfg.titleModel))
      .then((short) => this.d.db.updateDelegator(id, { short }, this.d.db.delegator(id)?.updated))
      .catch(() => {});
  }

  private stopsText(a: number) {
    return a >= 4 ? "I won't stop at any gate unless the verifier objects." : `I'll stop for you at gate ${a} (${["", "the spec", "the plan", "the merge request"][a]}).`;
  }

  /** CHAT-8: the chapter a delegator's message falls in: its stage when it was written. */
  private chapterOf(id: string): string {
    const b = this.d.db.delegator(id);
    return b ? STAGE_LABEL[b.stage === "rollback" ? "watch" : b.stage] : "Intent";
  }

  /** A message from the delegator, written by Towercab itself; it may point at an agent or a pull request. */
  private say(id: string, text: string, ref: MessageRef | null = null, chapter?: string) {
    this.d.db.addMessage(id, "assistant", text, [], this.now(), { chapter: chapter ?? this.chapterOf(id), ref });
  }

  private spawn(key: string, fn: () => Promise<void>) {
    if (this.running.has(key)) return;
    const p = fn()
      .catch((e: Error) => this.fail(key, e))
      .finally(() => {
        if (this.running.get(key) === p) this.running.delete(key);
      });
    this.running.set(key, p);
  }

  private fail(id: string, e: Error) {
    this.log(`${id}: ${e.message}`);
    this.d.db.updateDelegator(id, { status: "owner", note: e.message, next: "Something went wrong: tell me to retry" }, this.now());
    this.say(id, `Something went wrong: ${e.message}\n\nTell me to retry when it's fixed.`);
    for (const a of this.d.db.agents(id)) if (a.status === "running") this.d.db.updateAgent(a.id, { status: "failed" });
  }

  private step(b: Delegator) {
    if (b.note || b.held || this.running.has(b.id)) return;
    if (b.stage === "intent") {
      this.d.db.updateDelegator(b.id, { stage: "spec" }, this.now());
      this.spawn(b.id, () => this.work(b.id, "spec"));
    } else if ((WORK_STAGES as readonly string[]).includes(b.stage)) {
      const s = b.stage as WorkStage;
      if (b.gate === "none") this.spawn(b.id, () => this.work(b.id, s));
      else if (b.gate === "approved") this.spawn(b.id, () => this.pass(b.id, s));
    } else if (b.stage === "deploy") this.spawn(b.id, () => this.deploy(b.id));
    else if (b.stage === "watch" && (b.watch_next ?? 0) <= this.now()) this.spawn(b.id, () => this.watch(b.id));
  }

  private agentFor(b: Delegator, role: Role, stage: WorkStage | `task-${number}` | "investigate"): Agent {
    const db = this.d.db;
    const found = db.agentFor(b.id, role, stage);
    if (found) return found;
    const a: Agent = { id: `${b.id}/${stage}/${role}`, delegator: b.id, role, stage, round: 0, status: "idle", session: null, created: this.now() };
    db.insertAgent(a);
    return a;
  }

  /** Runs one agent turn, its prompt and answers kept in its own chat. */
  private async turn(a: Agent, round: number, spec: Omit<RunSpec, "role" | "resume" | "model">, chapterName?: string) {
    const db = this.d.db;
    const chapter = chapterName ?? `Round ${round}`;
    const extra = a.role === "builder" || a.role === "investigator" ? await this.connectorSetup(a) : { tools: [], note: "" };
    const prompt = extra.note ? `${extra.note}\n\n${spec.prompt}` : spec.prompt;
    db.updateAgent(a.id, { status: "running" });
    db.addMessage(a.id, "user", prompt, [], this.now(), { chapter });
    const res = await this.d.runner.run(
      {
        ...spec,
        prompt,
        ...(extra.tools.length ? { tools: [...(spec.tools ?? []), ...extra.tools] } : {}),
        ...(extra.connectors?.length ? { connectors: extra.connectors } : {}),
        role: a.role,
        resume: db.agent(a.id)?.session ?? null,
        model: this.d.cfg.model,
      },
      (text, tools) => db.addMessage(a.id, "assistant", text, tools, this.now(), { chapter }),
      (toolId, output) => db.setToolOutput(a.id, toolId, output),
    );
    db.updateAgent(a.id, { status: "idle", session: res.session });
    return res;
  }

  /** DEL-5..7: builder and verifier rounds, one pull request, then the gate. */
  private async work(id: string, stage: WorkStage): Promise<void> {
    const { db, cfg, forge, intents } = this.d;
    let b = db.delegator(id)!;
    const r = this.repoOf(b);
    const intent = await intents.read(b.intent_path);
    if (!intent) throw new Error(`The intent file ${b.intent_path} is gone from the intents repo.`);
    const branch = `tc/${b.id}-${stage}`;
    const feedback = b.feedback;
    db.updateDelegator(id, { status: "working", feedback: null, next: `The builder writes the ${WORD[stage]}` }, this.now());
    if (!feedback) this.say(id, `Starting the ${STAGE_LABEL[stage].toLowerCase()}: a builder writes it and a verifier checks it, up to ${cfg.maxRounds} rounds, before you see it.`);
    const wt = await forge.worktree(r, branch);
    const builder = this.agentFor(b, "builder", stage);
    const verifier = this.agentFor(b, "verifier", stage);
    let verdict: "pass" | "changes" = "changes";
    let report = "";
    let findings = "";
    let round = 0;
    for (round = 1; round <= cfg.maxRounds; round++) {
      db.updateAgent(builder.id, { round });
      db.updateAgent(verifier.id, { round });
      db.updateDelegator(id, { next: round === 1 ? `The builder writes the ${WORD[stage]}` : `Round ${round}: the builder fixes the verifier's findings` }, this.now());
      const fake = { stage, round, intent: b.id };
      const prompt =
        round === 1 && !db.agent(builder.id)?.session
          ? stagePrompt(stage, intent, b.id) + (feedback ? `\n\n# The owner asks\n\n${feedback}` : "")
          : round === 1 && feedback
            ? `The owner asks for changes:\n\n${feedback}`
            : `The verifier found these problems. Fix them all:\n\n${findings}`;
      this.say(
        id,
        round === 1 ? `The builder starts on the ${WORD[stage]}.` : `Round ${round}: the builder fixes what the verifier found.`,
        { kind: "agent", id: builder.id, label: `Builder · ${STAGE_LABEL[stage]} · round ${round}` },
      );
      await this.turn(builder, round, { cwd: wt, system: BUILDER_SYSTEM, prompt, fake });
      if (!(await forge.commit(r, wt, `${stage}: ${b.title} (round ${round})`)))
        throw new Error(`The ${stage} builder changed nothing.`);
      db.updateDelegator(id, { next: `Round ${round}: the verifier checks the ${WORD[stage]}` }, this.now());
      const res = await this.turn(verifier, round, {
        cwd: wt,
        system: VERIFIER_SYSTEM.replace("BASE", forge.base(r)),
        prompt: `Round ${round}. Check the ${WORD[stage]} for this intent.\n\n# The intent: ${intent.title}\n\n${intent.body}`,
        schema: VERDICT_SCHEMA,
        fake,
      });
      const out = (res.structured ?? safeJson(res.text)) as { verdict?: string; findings?: string; report?: string } | null;
      verdict = out?.verdict === "pass" ? "pass" : "changes";
      findings = out?.findings || res.text;
      report = out?.report || res.text;
      this.say(
        id,
        verdict === "pass" ? `Round ${round}: the verifier passed it.` : `Round ${round}: the verifier wants changes. ${firstLine(findings)}`,
        { kind: "agent", id: verifier.id, label: `Verifier · ${STAGE_LABEL[stage]} · round ${round}` },
      );
      if (verdict === "pass") break;
    }
    round = Math.min(round, cfg.maxRounds);
    b = db.delegator(id)!;
    const title = `${STAGE_LABEL[stage]}: ${b.title}`;
    const pr = await forge.publish(r, wt, branch, title, `${intent.title}\n\nIntent: \`${b.intent_path}\`\n\nOpened by Towercab.`, b.prs[stage] ?? null);
    await forge.comment(r, pr, `**Verifier report** (${round} round${round > 1 ? "s" : ""}, verdict: **${verdict}**)\n\n${report}`);
    const prs = { ...b.prs, [stage]: { num: pr.num, url: pr.url, verdict, rounds: round } };
    db.updateDelegator(id, { prs }, this.now());
    const prRef: MessageRef = { kind: "pr", id: pr.url, label: `${STAGE_LABEL[stage]} #${pr.num}` };
    this.say(id, `${b.prs[stage] ? "Updated" : "Opened"} the ${WORD[stage]} pull request, with the verifier's report on it.`, prRef);
    const gate = GATE_OF[stage];
    if (verdict === "pass" && !needsOwner(gate, b.autonomy)) {
      this.say(id, `The ${WORD[stage]} passed the verifier after ${round} round${round > 1 ? "s" : ""}. At a${b.autonomy} gate ${gate} is mine, so I'm merging it.`);
      return this.pass(id, stage);
    }
    db.updateDelegator(id, { gate: "waiting", status: "owner", next: `Approve the ${WORD[stage]} PR, or tell me what to change` }, this.now());
    this.say(
      id,
      verdict === "pass"
        ? `The ${WORD[stage]} is ready for you.\n\nThe verifier passed it after ${round} round${round > 1 ? "s" : ""}: ${report}\n\nApprove it, or tell me what to change.`
        : `The verifier still has findings after ${round} rounds, so this waits for you.\n\n${findings}\n\nApprove it anyway, or tell me what to change.`,
    );
  }

  /** DEL-8: the gate passes: merge, and on to the next stage. */
  private async pass(id: string, stage: WorkStage): Promise<void> {
    const { db, forge } = this.d;
    const b = db.delegator(id)!;
    const pr = b.prs[stage];
    if (!pr) throw new Error(`There is no ${stage} pull request to merge.`);
    db.updateDelegator(id, { status: "working", next: `Merging the ${WORD[stage]}` }, this.now());
    await forge.merge(this.repoOf(b), pr, `tc/${b.id}-${stage}`, `${STAGE_LABEL[stage]}: ${b.title}`);
    for (const a of db.agents(id)) if (a.stage === stage && a.role !== "delegator") db.updateAgent(a.id, { status: "finished" });
    const next = NEXT_OF[stage];
    db.updateDelegator(id, { stage: next, gate: "none", status: next === "deploy" ? "waiting" : "working", next: next === "deploy" ? "Deploying" : `Starting the ${next}` }, this.now());
    this.say(id, `Merged the ${WORD[stage]}.`, { kind: "pr", id: pr.url, label: `${STAGE_LABEL[stage]} #${pr.num}` }, STAGE_LABEL[stage]);
    if (next === "deploy") return this.deploy(id);
    return this.work(id, next as WorkStage);
  }

  /** DEL-9: deploy runs by itself; the merge deploys when no command is set. */
  private async deploy(id: string): Promise<void> {
    const { db, forge } = this.d;
    const b = db.delegator(id)!;
    const r = this.repoOf(b);
    db.updateDelegator(id, { status: "waiting", next: "Deploying" }, this.now());
    if (r.deploy) {
      const dir = await forge.clone(r);
      const res = await sh(r.deploy, dir);
      if (!res.ok) throw new Error(`The deploy command failed: ${tail(res.err || res.out)}`);
    }
    if (!r.watch) {
      db.updateDelegator(id, { stage: "done", status: "done", next: "Nothing left to do" }, this.now());
      this.say(id, `Deployed. This repo has no watch command, so there was nothing to watch: done.`);
      return;
    }
    const mins = r.watchMinutes ?? 10;
    db.updateDelegator(id, { stage: "watch", status: "waiting", watch_until: this.now() + mins * 60_000, watch_next: this.now(), next: `Watching for ${mins} minutes` }, this.now());
    this.say(id, `Deployed. Watching it for ${mins} minutes.`);
  }

  /** DEL-9: one watch check; a failure rolls back and hands the decision to the owner. */
  private async watch(id: string): Promise<void> {
    const { db, forge } = this.d;
    const b = db.delegator(id)!;
    const r = this.repoOf(b);
    const dir = await forge.clone(r);
    const res = await sh(r.watch!, dir, 5 * 60_000);
    if (res.ok) {
      if (this.now() >= (b.watch_until ?? 0)) {
        db.updateDelegator(id, { stage: "done", status: "done", next: "Nothing left to do" }, this.now());
        this.say(id, `It stayed healthy through the watch. Done.`);
      } else db.updateDelegator(id, { watch_next: this.now() + (r.watchEverySeconds ?? 60) * 1000 }, this.now());
      return;
    }
    let rolled = "No rollback command is set for this repo, so nothing was rolled back.";
    if (r.rollback) {
      const rb = await sh(r.rollback, dir);
      rolled = rb.ok ? "I rolled it back." : `The rollback failed too: ${tail(rb.err || rb.out)}`;
    }
    db.updateDelegator(id, { stage: "rollback", status: "owner", next: "Decide what happens next" }, this.now());
    this.say(id, `The watch failed: ${tail(res.err || res.out)}\n\n${rolled} What should happen next?`);
  }

  // ---- The owner's side (DEL-8, DEL-10) ----

  statusText(b: Delegator): string {
    const prs = Object.entries(b.prs)
      .map(([s, p]) => `${s}: ${p.url}${p.verdict ? ` (verifier ${p.verdict} after ${p.rounds} rounds)` : ""}`)
      .join("; ");
    return [
      `Intent: ${b.title} (${b.kind}) in ${b.repo}, autonomy a${b.autonomy}.`,
      `Stage: ${STAGE_LABEL[b.stage]}. Status: ${b.status}. ${b.gate === "waiting" ? "Waiting at the gate for the owner." : ""}`,
      `Next: ${b.next}.`,
      b.held ? "Held: nothing runs until the owner says start." : "",
      prs ? `Pull requests: ${prs}.` : "",
      b.note ? `Problem: ${b.note}` : "",
    ]
      .filter(Boolean)
      .join("\n");
  }

  /** DEL-18: a pull request of this intent on GitHub (or the local page), for the delegator. */
  async readPr(id: string, which: string): Promise<string> {
    const b = this.d.db.delegator(id);
    if (!b) return "No such intent.";
    const urls = which.startsWith("http")
      ? [which]
      : Object.entries(b.prs)
          .filter(([st]) => !which || st === which || STAGE_LABEL[st as WorkStage].toLowerCase().startsWith(which.toLowerCase()))
          .map(([, p]) => p.url);
    if (!urls.length) return "This intent has no pull request yet.";
    const out: string[] = [];
    for (const u of urls) {
      if (!parsePrUrl(u)) {
        const m = /^\/pr\/([^/]+)\/(\d+)$/.exec(u);
        const p = m ? this.d.forge.localPr(decodeURIComponent(m[1]!), Number(m[2])) : null;
        out.push(p ? `${p.title} (#${p.num}, local repo): ${p.state}. Local repos have no CI checks.` : `${u}: not found.`);
      } else if (!this.d.github) out.push(`${u}: GitHub reading is off.`);
      else out.push(`${u}\n${await this.d.github.pr(u).catch((e: Error) => `Couldn't read it: ${e.message}`)}`);
    }
    return out.join("\n\n");
  }

  /** DEL-19: the owner asks for a pull request's CI to be fixed: a builder works on that pull request's branch. */
  fixCi(id: string, which: string, problem: string): string {
    const b = this.d.db.delegator(id);
    if (!b) return "No such intent.";
    const entry = Object.entries(b.prs).find(([st, p]) => st === which || p.url === which || STAGE_LABEL[st as WorkStage].toLowerCase().startsWith(which.toLowerCase()));
    if (!entry) return `There is no ${which} pull request to fix.`;
    const [stage, pr] = entry as [WorkStage, NonNullable<Delegator["prs"][WorkStage]>];
    const ref = parsePrUrl(pr.url);
    const r = ref
      ? this.d.cfg.repos.find((x) => x.github?.toLowerCase() === ref.repo.toLowerCase())
      : this.d.cfg.repos.find((x) => pr.url.startsWith(`/pr/${encodeURIComponent(x.name)}/`));
    if (!r) return `${ref?.repo ?? pr.url} is not a repo in the config, so no builder can work on it.`;
    if (this.running.has(id)) return "Agents are already working on this intent; ask again when they're done.";
    this.d.db.updateDelegator(id, { status: "working", next: `A builder fixes the ${WORD[stage]} pull request's CI` }, this.now());
    this.spawn(id, async () => {
      const { db, forge } = this.d;
      const branch = ref
        ? ((await this.d.github?.head(pr.url)) ?? `tc/${id}-${stage}`)
        : (forge.localPr(r.name, pr.num)?.branch ?? `tc/${id}-${stage}`);
      const checks = await this.readPr(id, pr.url);
      const builder = this.agentFor(db.delegator(id)!, "builder", stage);
      const round = (db.agent(builder.id)?.round ?? 0) + 1;
      db.updateAgent(builder.id, { round });
      this.say(id, `A builder is fixing the ${WORD[stage]} pull request's CI on its own branch.`, { kind: "agent", id: builder.id, label: `Builder · ${STAGE_LABEL[stage]} · CI fix` });
      const wt = await forge.worktree(r, branch);
      await this.turn(builder, round, {
        cwd: wt,
        system: BUILDER_SYSTEM,
        prompt: `The CI of this pull request (${pr.url}) has a problem. Find out why and fix it on this branch. Use \`gh run view --log-failed\` when a job failed. If the fix belongs outside this pull request (a ruleset, a secret, another repo), change nothing and say exactly what the owner must do.\n\n# What the owner says\n\n${problem}\n\n# The checks now\n\n${checks}`,
        fake: { stage, round, intent: id },
      });
      const changed = await forge.commit(r, wt, `fix(ci): ${b.title}`);
      const last = db.messages(builder.id).filter((m) => m.role === "assistant" && m.text).at(-1)?.text ?? "";
      if (changed) {
        await forge.publish(r, wt, branch, `${STAGE_LABEL[stage]}: ${b.title}`, "", pr);
        this.say(id, `Pushed a CI fix to the ${WORD[stage]} pull request; its checks run again now.\n\n${firstLine(last)}`, { kind: "pr", id: pr.url, label: `${STAGE_LABEL[stage]} #${pr.num}` });
      } else this.say(id, `The builder changed nothing on the branch. What it found:\n\n${last}`, { kind: "agent", id: builder.id, label: `Builder · ${STAGE_LABEL[stage]} · CI fix` });
      const now = db.delegator(id)!;
      db.updateDelegator(id, { status: now.gate === "waiting" ? "owner" : now.held ? "waiting" : "working", next: now.gate === "waiting" ? `Approve the ${WORD[stage]} PR, or tell me what to change` : now.next }, this.now());
    });
    return `A builder is on it: it works on the ${WORD[stage]} pull request's branch and pushes the fix there.`;
  }

  private repoNamed(name: string): RepoConfig | undefined {
    const n = name.toLowerCase().replace(/^https:\/\/github\.com\//, "");
    return this.d.cfg.repos.find((r) => r.name.toLowerCase() === n || r.github?.toLowerCase() === n);
  }

  private setTask(id: string, n: number, patch: Partial<Task>) {
    const b = this.d.db.delegator(id)!;
    this.d.db.updateDelegator(id, { tasks: b.tasks.map((t) => (t.n === n ? { ...t, ...patch } : t)) }, this.now());
  }

  /** DEL-20: the delegator hands side work to a builder and a verifier, in its own branch and pull request. */
  delegate(id: string, repoName: string, text: string): string {
    const b = this.d.db.delegator(id);
    if (!b) return "No such intent.";
    const r = this.repoNamed(repoName);
    if (!r) return `"${repoName}" is not a repo in the config (${this.d.cfg.repos.map((x) => x.name).join(", ")}).`;
    if (!text.trim()) return "Give the builder a brief: what to do and why.";
    if (this.running.has(id)) return "Agents are already working on this intent; ask again when they're done.";
    const n = b.tasks.length + 1;
    const title = firstLine(text).replace(/[.:]$/, "").slice(0, 72);
    const task: Task = { n, repo: r.name, title, text, branch: `tc/${id}-task${n}`, pr: null, status: "working" };
    this.d.db.updateDelegator(id, { tasks: [...b.tasks, task], status: "working", next: `Task ${n}: a builder works in ${r.name}` }, this.now());
    this.spawn(id, () => this.runTask(id, n));
    return `Task ${n} handed to a builder in ${r.name}: ${title}. A verifier checks it before you see it.`;
  }

  private async runTask(id: string, n: number): Promise<void> {
    const { db, cfg, forge } = this.d;
    const b = db.delegator(id)!;
    const t = b.tasks.find((x) => x.n === n)!;
    const r = this.repoNamed(t.repo)!;
    const key = `task-${n}` as const;
    const label = `Task ${n}`;
    const builder = this.agentFor(b, "builder", key);
    const verifier = this.agentFor(b, "verifier", key);
    try {
      const wt = await forge.worktree(r, t.branch);
      let findings = "";
      let verdict: "pass" | "changes" = "changes";
      let report = "";
      let round = 1;
      let changed = false;
      for (round = 1; round <= cfg.maxRounds; round++) {
        db.updateAgent(builder.id, { round });
        db.updateAgent(verifier.id, { round });
        this.say(id, round === 1 ? `${label}: the builder starts in ${r.name}.` : `${label}, round ${round}: the builder fixes what the verifier found.`, { kind: "agent", id: builder.id, label: `Builder · ${label} · round ${round}` });
        await this.turn(builder, round, {
          cwd: wt,
          system: TASK_SYSTEM,
          prompt: round === 1 ? `${t.text}\n\n(Intent this belongs to: ${b.title}.)` : `The verifier found these problems. Fix them all:\n\n${findings}`,
          fake: { stage: "task", round, intent: `${id}-task${n}` },
        });
        changed = await forge.commit(r, wt, `${t.title} (round ${round})`);
        const res = await this.turn(verifier, round, {
          cwd: wt,
          system: VERIFIER_SYSTEM.replace("BASE", forge.base(r)),
          prompt: `Round ${round}. Check that this task is done fully and correctly${changed ? "" : " (the builder changed no files; check what it did with gh or other tools)"}.\n\n# The task\n\n${t.text}`,
          schema: VERDICT_SCHEMA,
          fake: { stage: "task", round, intent: `${id}-task${n}` },
        });
        const out = (res.structured ?? safeJson(res.text)) as { verdict?: string; findings?: string; report?: string } | null;
        verdict = out?.verdict === "pass" ? "pass" : "changes";
        findings = out?.findings || res.text;
        report = out?.report || res.text;
        this.say(id, verdict === "pass" ? `${label}, round ${round}: the verifier passed it.` : `${label}, round ${round}: the verifier wants changes. ${firstLine(findings)}`, { kind: "agent", id: verifier.id, label: `Verifier · ${label} · round ${round}` });
        if (verdict === "pass") break;
      }
      round = Math.min(round, cfg.maxRounds);
      for (const a of [builder, verifier]) db.updateAgent(a.id, { status: "finished" });
      if (!changed) {
        this.setTask(id, n, { status: "done" });
        this.say(id, `${label} needed no pull request: nothing in the repo's files changed. The verifier ${verdict === "pass" ? "passed it" : "still has findings"}:\n\n${report}`);
      } else {
        const pr = await forge.publish(r, wt, t.branch, t.title, `${t.text}\n\nDelegated by Towercab for the intent "${b.title}".`, null);
        await forge.comment(r, pr, `**Verifier report** (${round} round${round > 1 ? "s" : ""}, verdict: **${verdict}**)\n\n${report}`);
        this.setTask(id, n, { status: "waiting", pr: { num: pr.num, url: pr.url, verdict, rounds: round } });
        this.say(id, `${label} is ready in ${r.name}${verdict === "pass" ? "" : ", though the verifier still has findings"}. Tell me to merge it, or what to change.\n\n${report}`, { kind: "pr", id: pr.url, label: `${label} · ${r.name} #${pr.num}` });
      }
    } catch (e) {
      this.setTask(id, n, { status: "failed" });
      for (const a of [builder, verifier]) if (db.agent(a.id)?.status === "running") db.updateAgent(a.id, { status: "failed" });
      this.say(id, `${label} failed: ${(e as Error).message}`);
    }
    this.settleStatus(id);
  }

  /** After side work: back to what the intent itself waits on. */
  private settleStatus(id: string) {
    const b = this.d.db.delegator(id)!;
    const waitingTask = b.tasks.some((t) => t.status === "waiting");
    const asking = this.d.db.requests(id).find((q) => q.status === "pending");
    const status = b.gate === "waiting" || waitingTask || asking ? "owner" : b.held ? "waiting" : b.status === "working" && !this.running.has(id) ? "waiting" : b.status;
    const next = asking
      ? `Allow or deny the ${asking.role}'s request for ${asking.connector}`
      : b.gate === "waiting"
        ? `Approve the ${b.stage}, or tell me what to change`
        : waitingTask
          ? "Merge the task's pull request, or tell me what to change"
          : b.next.startsWith("Allow or deny")
            ? "Waiting"
            : b.next;
    this.d.db.updateDelegator(id, { status, next }, this.now());
  }

  // ---- DEL-24..26: connectors, tool by tool, once the owner allows ----

  /** What a builder or investigator gets this turn: the request tool, its role's permitted tools, and news. */
  private async connectorSetup(a: Agent): Promise<{ tools: OwnTool[]; connectors?: RunSpec["connectors"]; note: string }> {
    const { db } = this.d;
    const tools: OwnTool[] = [
      {
        name: "request_connector",
        description: `Ask the owner for tools of one of their claude.ai connectors (e.g. Notion, Gmail, Railway) when you need them. connector: its name; tools: the tool names you need, comma separated; why: one plain sentence. ${a.role === "investigator" ? "You may only ask for read-only tools. " : ""}After asking, end your turn and say what you are waiting for.`,
        args: ["connector", "tools", "why"],
        handler: async (x) => this.requestConnector(a, x.connector ?? "", x.tools ?? "", x.why ?? ""),
      },
    ];
    const news: string[] = [];
    for (const q of db.requests(a.delegator).filter((r) => r.agent === a.id && r.status !== "pending" && !r.told)) {
      news.push(q.status === "allowed" ? `The owner allowed ${q.connector}: ${q.tools.join(", ")}. You have them now.` : `The owner denied your request for ${q.connector} (${q.tools.join(", ")}). Go on without it.`);
      db.updateRequest(q.id, { told: 1 });
    }
    const permits = db.permits(a.role);
    if (!permits.length || !this.d.catalog) return { tools, note: news.join("\n") };
    const list = await this.d.catalog.list().catch(() => []);
    const connectors = list
      .map((c) => {
        const allowed = permits
          .filter((p) => p.connector === c.name && c.tools.some((t) => t.name === p.tool && (a.role !== "investigator" || t.readOnly)))
          .map((p) => p.tool);
        return { key: c.key, url: c.url, id: c.id, allowed, all: c.tools.map((t) => t.name) };
      })
      .filter((c) => c.allowed.length);
    return { tools, connectors, note: news.join("\n") };
  }

  /** DEL-24, DEL-26: an agent asks; its delegator waits for the owner. */
  async requestConnector(a: Agent, name: string, toolsText: string, why: string): Promise<string> {
    const { db, catalog } = this.d;
    if (!catalog) return "Connectors are off in this Towercab.";
    const list = await catalog.list();
    const c = findConnector(list, name);
    if (!c) return `There is no connector "${name}". The owner's connectors: ${list.map((x) => x.name).join(", ") || "none"}.`;
    const wanted = toolsText.split(/[,\s]+/).map((t) => t.trim().replace(new RegExp(`^mcp__${c.key}__`), "")).filter(Boolean);
    if (!wanted.length) return `Name the tools you need. ${c.name} has: ${c.tools.map((t) => `${t.name}${t.readOnly ? "" : " (writes)"}`).join(", ")}.`;
    const unknown = wanted.filter((t) => !c.tools.some((x) => x.name === t));
    if (unknown.length) return `${c.name} has no tool ${unknown.join(", ")}. It has: ${c.tools.map((t) => t.name).join(", ")}.`;
    const writes = wanted.filter((t) => !c.tools.find((x) => x.name === t)!.readOnly);
    if (a.role === "investigator" && writes.length)
      return `You only read, and ${writes.join(", ")} change things. Ask only for read-only tools: ${c.tools.filter((t) => t.readOnly).map((t) => t.name).join(", ")}.`;
    const have = new Set(db.permits(a.role).filter((p) => p.connector === c.name).map((p) => p.tool));
    const missing = wanted.filter((t) => !have.has(t));
    if (!missing.length) return `Those are already allowed for you; they are in your next turn.`;
    const q = db.addRequest({ delegator: a.delegator, agent: a.id, role: a.role, connector: c.name, tools: missing, why, writes: writes.filter((t) => missing.includes(t)), at: this.now() });
    const who = a.role === "investigator" ? "The investigator" : "The builder";
    this.say(a.delegator, `${who} asks for ${c.name}: ${missing.join(", ")}.${q.writes.length ? ` ${q.writes.join(", ")} can change things in ${c.name}.` : ""}\n\nWhy: ${why || "(no reason given)"}`, { kind: "request", id: String(q.id), label: `${c.name}: ${missing.join(", ")}` });
    this.settleStatus(a.delegator);
    return `Asked the owner for ${c.name}: ${missing.join(", ")}. End your turn now and say what you are waiting for.`;
  }

  /** DEL-25: the owner allows: the tools are the role's until revoked; an investigator goes on by itself. */
  allowRequest(reqId: number): string {
    const { db } = this.d;
    const q = db.request(reqId);
    if (!q) return "No such request.";
    if (q.status !== "pending") return `That request is already ${q.status}.`;
    db.updateRequest(reqId, { status: "allowed" });
    for (const tool of q.tools) db.addPermit({ role: q.role, connector: q.connector, tool, at: this.now() });
    this.say(q.delegator, `Allowed ${q.connector} (${q.tools.join(", ")}) for every ${q.role}, until you revoke it.`);
    this.settleStatus(q.delegator);
    if (q.role === "investigator") {
      void this.investigate(q.delegator, `The owner allowed ${q.connector}: ${q.tools.join(", ")}. Finish the question you were answering, using them.`).then((answer) =>
        this.say(q.delegator, `The investigator's answer, now with ${q.connector}:\n\n${answer}`),
      );
    }
    return "Allowed.";
  }

  denyRequest(reqId: number): string {
    const { db } = this.d;
    const q = db.request(reqId);
    if (!q) return "No such request.";
    if (q.status !== "pending") return `That request is already ${q.status}.`;
    db.updateRequest(reqId, { status: "denied" });
    this.say(q.delegator, `Denied ${q.connector} (${q.tools.join(", ")}). The ${q.role} is told on its next turn.`);
    this.settleStatus(q.delegator);
    return "Denied.";
  }

  revokePermit(role: string, connector: string, tool: string) {
    this.d.db.removePermit(role, connector, tool);
  }

  /** DEL-20: the owner merges a delegated task's pull request. */
  mergeTask(id: string, n: number): string {
    const b = this.d.db.delegator(id);
    const t = b?.tasks.find((x) => x.n === n);
    if (!b || !t) return `There is no task ${n}.`;
    if (t.status !== "waiting" || !t.pr) return `Task ${n} has no pull request waiting to merge.`;
    if (this.running.has(id)) return "Agents are still working on this intent; ask again when they're done.";
    const pr = t.pr;
    this.spawn(id, async () => {
      await this.d.forge.merge(this.repoNamed(t.repo)!, pr, t.branch, t.title);
      this.setTask(id, n, { status: "merged" });
      this.say(id, `Merged task ${n}.`, { kind: "pr", id: pr.url, label: `Task ${n} · ${t.repo} #${pr.num}` });
      this.settleStatus(id);
    });
    return `Merging task ${n}.`;
  }

  private reposText(): string {
    return `${join(this.d.cfg.dataDir, "repos")} (${this.d.cfg.repos.map((r) => `${r.name} = ${r.github ?? r.path}`).join(", ")})`;
  }

  /** DEL-21: the delegator asks the read-only investigator; its answer comes back as the tool's result. */
  async investigate(id: string, question: string): Promise<string> {
    const { db } = this.d;
    const b = db.delegator(id);
    if (!b) return "No such intent.";
    if (!question.trim()) return "Ask a question.";
    return this.asks.with(id, async () => {
      const inv = this.agentFor(db.delegator(id)!, "investigator", "investigate");
      const n = (db.agent(inv.id)?.round ?? 0) + 1;
      db.updateAgent(inv.id, { round: n });
      this.say(id, `Asked the investigator: ${firstLine(question)}`, { kind: "agent", id: inv.id, label: `Investigator · question ${n}` });
      try {
        const res = await this.turn(
          inv,
          n,
          {
            cwd: scratch(this.d.cfg.dataDir, id),
            system: INVESTIGATOR_SYSTEM.replace("REPOS", this.reposText()),
            prompt: `${question}\n\n<intent>\n${this.statusText(db.delegator(id)!)}\n</intent>`,
            fake: { stage: "investigate", round: n, intent: id },
          },
          `Question ${n}`,
        );
        return res.text || "The investigator gave no answer.";
      } catch (e) {
        db.updateAgent(inv.id, { status: "failed" });
        return `The investigator stopped: ${(e as Error).message}`;
      }
    });
  }

  /** DEL-16: the owner lets a held delegator go on. */
  start(id: string): string {
    const b = this.d.db.delegator(id);
    if (!b) return "No such intent.";
    if (!b.held) return "It isn't held; it's already going.";
    if (b.gate === "waiting") {
      this.d.db.updateDelegator(id, { held: 0 }, this.now());
      return "It's yours to approve now: it waits at the gate. Approve it, or tell me what to change.";
    }
    this.d.db.updateDelegator(id, { held: 0, status: "working", next: b.stage === "intent" ? "Starting the spec" : `Going on with the ${STAGE_LABEL[b.stage].toLowerCase()}` }, this.now());
    this.say(id, "Starting.");
    this.step(this.d.db.delegator(id)!);
    return "Started.";
  }

  approve(id: string): string {
    const b = this.d.db.delegator(id);
    if (!b) return "No such intent.";
    if (b.gate !== "waiting") return "Nothing is waiting at a gate right now.";
    this.d.db.updateDelegator(id, { gate: "approved", status: "working", next: "Merging", held: 0 }, this.now());
    this.step(this.d.db.delegator(id)!);
    return `Approved: merging the ${b.stage} and moving on.`;
  }

  requestChanges(id: string, feedback: string): string {
    const b = this.d.db.delegator(id);
    if (!b) return "No such intent.";
    if (b.gate !== "waiting") return "Nothing is waiting at a gate right now, so there is nothing to change yet.";
    this.d.db.updateDelegator(id, { gate: "none", feedback, status: "working", next: "The builder makes your changes" }, this.now());
    this.step(this.d.db.delegator(id)!);
    return `Sent to the builder. The verifier checks it again before it comes back to you.`;
  }

  retry(id: string): string {
    const b = this.d.db.delegator(id);
    if (!b?.note) return "Nothing failed, so there is nothing to retry.";
    this.d.db.updateDelegator(id, { note: null, status: "working", next: "Trying again" }, this.now());
    this.step(this.d.db.delegator(id)!);
    return "Trying again.";
  }

  close(id: string): string {
    this.d.db.updateDelegator(id, { status: "done", note: null, next: "Closed by you" }, this.now());
    return "Closed.";
  }

  /** CHAT-3: the owner writes to a delegator; it answers through its own Claude session. */
  talk(id: string, text: string): Promise<void> {
    const db = this.d.db;
    db.addMessage(id, "user", text, [], this.now(), { chapter: this.chapterOf(id) });
    return this.chats.with(id, async () => {
      const b = db.delegator(id);
      if (!b) throw new Error("No such intent.");
      const tools: OwnTool[] = [
        { name: "get_status", description: "Where the intent stands now.", args: [], handler: async () => this.statusText(db.delegator(id)!) },
        {
          name: "investigate",
          description: "Ask the investigator, a read-only agent that can read files, GitHub (gh), git and the web, to find something out. It answers with evidence. question: the full question, with what you already know.",
          args: ["question"],
          handler: async (a) => this.investigate(id, a.question ?? ""),
        },
        {
          name: "fix_ci",
          description: "The owner asks for a pull request's failing or stuck CI to be fixed: a builder works on that pull request's branch and pushes. pr: spec, plan, build or its URL; problem: what is wrong, in the owner's words plus what you read.",
          args: ["pr", "problem"],
          handler: async (a) => this.fixCi(id, a.pr ?? "", a.problem ?? ""),
        },
        {
          name: "delegate",
          description: "Hand a piece of work to a builder (checked by a verifier) in one configured repo: anything outside this intent's own stages, such as a CI workflow, a fix on main, or a GitHub setting like a ruleset (the builder changes it with gh). repo: its name in the config or owner/name; task: the full brief.",
          args: ["repo", "task"],
          handler: async (a) => this.delegate(id, a.repo ?? "", a.task ?? ""),
        },
        { name: "merge_task", description: "The owner says to merge a delegated task's pull request. task: its number.", args: ["task"], handler: async (a) => this.mergeTask(id, Number(a.task)) },
        { name: "start", description: "The owner lets a held intent go on: Towercab starts working on it.", args: [], handler: async () => this.start(id) },
        { name: "approve_gate", description: "The owner approves what waits at the gate: merge it and go on.", args: [], handler: async () => this.approve(id) },
        { name: "request_changes", description: "The owner asks for changes at the gate; feedback is their words.", args: ["feedback"], handler: async (a) => this.requestChanges(id, a.feedback ?? "") },
        { name: "retry", description: "Try the failed step again.", args: [], handler: async () => this.retry(id) },
        { name: "close", description: "The owner closes this intent: nothing more happens.", args: [], handler: async () => this.close(id) },
      ];
      db.updateAgent(id, { status: "running" });
      try {
        const res = await this.d.runner.run(
          {
            role: "delegator",
            cwd: scratch(this.d.cfg.dataDir, id),
            system: DELEGATOR_SYSTEM,
            prompt: `${text}\n\n<state>\n${this.statusText(b)}\n</state>`,
            resume: b.session,
            model: this.d.cfg.model,
            tools,
          },
          (t, calls) => db.addMessage(id, "assistant", t, calls, this.now(), { chapter: this.chapterOf(id) }),
          (toolId, output) => db.setToolOutput(id, toolId, output),
        );
        db.updateDelegator(id, { session: res.session }, this.now());
      } catch (e) {
        this.say(id, `I couldn't answer: ${(e as Error).message}`);
      } finally {
        db.updateAgent(id, { status: "idle" });
      }
    });
  }
}

function safeJson(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}

/** The delegator's own folder: where its commands may write. */
function scratch(dataDir: string, id: string): string {
  const d = join(dataDir, "scratch", id.replace(/[^\w.-]/g, "_"));
  mkdirSync(d, { recursive: true });
  return d;
}

const firstLine = (s: string) => {
  const l = s.trim().split("\n")[0] ?? "";
  return l.length > 200 ? `${l.slice(0, 200)}…` : l;
};

const tail = (s: string) => s.trim().split("\n").slice(-8).join("\n").slice(-1500);
