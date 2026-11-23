// DEL-2..12: the babysitters. Each walks one intent from spec to production, starting a builder and a
// verifier at each work stage and stopping at the gates its autonomy leaves to the owner.

import { join } from "node:path";
import { fallbackShort, type OwnTool, type Runner, type RunSpec } from "./agents.ts";
import type { Config, RepoConfig } from "./config.ts";
import type { Db } from "./db.ts";
import { Locks, sh } from "./exec.ts";
import type { Forge } from "./forge.ts";
import type { Intent, IntentSource } from "./intents.ts";
import { type GitHubReader, parsePrUrl } from "./github.ts";
import { intentId } from "./mapper.ts";
import {
  type Agent,
  type Babysitter,
  type MessageRef,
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

const BABYSITTER_SYSTEM = `You are a babysitter in Towercab, the owner's software factory. You walk one intent to
production: spec, plan, build and merge request, deploy, watch. You do no work yourself: builders and verifiers do
it, and Towercab starts them for you. You talk with the owner: tell them where things stand in a few plain
sentences, answer their questions, and act on their decisions with your tools (start, approve_gate,
request_changes, fix_ci, retry, close). Only start, approve, request changes or fix CI when the owner clearly asks
for it. You can read GitHub: github_pr shows a pull request's checks and the checks its base branch requires,
github_log shows a failed job's log. Look before you answer a question about a pull request or CI; never guess.
Each message from the owner ends with the current state; trust it over your memory.`;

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
  /** DEL-18: what the babysitter reads on GitHub. */
  github?: GitHubReader;
  now?: () => number;
  log?: (line: string) => void;
}

export class Factory {
  private running = new Map<string, Promise<void>>();
  /** Short titles are made one at a time. */
  naming: Promise<void> = Promise.resolve();
  private chats = new Locks();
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

  private repoOf(b: Babysitter): RepoConfig {
    const r = this.d.cfg.repos.find((x) => x.name === b.repo);
    if (!r) throw new Error(`The repo "${b.repo}" is not in the config.`);
    return r;
  }

  /** Waits until nothing runs (tests). */
  async settle(): Promise<void> {
    while (this.running.size) await Promise.all([...this.running.values()]);
  }

  /** One pass: read new intents, then move every babysitter that can move. */
  async tick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      if (this.now() - this.lastSync >= this.d.cfg.pollSeconds * 1000) {
        this.lastSync = this.now();
        await this.syncIntents().catch((e: Error) => this.log(`intents: ${e.message}`));
      }
      for (const b of this.d.db.babysitters()) this.step(b);
    } finally {
      this.ticking = false;
    }
  }

  /** DEL-2: every intent merged on main gets one babysitter, once. */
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

  create(intent: Intent): Babysitter {
    const base = intentId(intent.path).replace(/[^\w-]/g, "-").slice(0, 60);
    let id = base;
    for (let n = 2; this.d.db.babysitter(id); n++) id = `${base}-${n}`;
    const now = this.now();
    const im = intent.imported;
    const held = Boolean(this.d.cfg.hold || (im && im.stage !== "intent" && im.stage !== "done"));
    const b: Babysitter = {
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
    this.d.db.insertBabysitter(b);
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
      .then((short) => this.d.db.updateBabysitter(id, { short }, this.d.db.babysitter(id)?.updated))
      .catch(() => {});
  }

  private stopsText(a: number) {
    return a >= 4 ? "I won't stop at any gate unless the verifier objects." : `I'll stop for you at gate ${a} (${["", "the spec", "the plan", "the merge request"][a]}).`;
  }

  /** CHAT-8: the chapter a babysitter's message falls in: its stage when it was written. */
  private chapterOf(id: string): string {
    const b = this.d.db.babysitter(id);
    return b ? STAGE_LABEL[b.stage === "rollback" ? "watch" : b.stage] : "Intent";
  }

  /** A message from the babysitter, written by Towercab itself; it may point at an agent or a pull request. */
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
    this.d.db.updateBabysitter(id, { status: "owner", note: e.message, next: "Something went wrong: tell me to retry" }, this.now());
    this.say(id, `Something went wrong: ${e.message}\n\nTell me to retry when it's fixed.`);
    for (const a of this.d.db.agents(id)) if (a.status === "running") this.d.db.updateAgent(a.id, { status: "failed" });
  }

  private step(b: Babysitter) {
    if (b.note || b.held || this.running.has(b.id)) return;
    if (b.stage === "intent") {
      this.d.db.updateBabysitter(b.id, { stage: "spec" }, this.now());
      this.spawn(b.id, () => this.work(b.id, "spec"));
    } else if ((WORK_STAGES as readonly string[]).includes(b.stage)) {
      const s = b.stage as WorkStage;
      if (b.gate === "none") this.spawn(b.id, () => this.work(b.id, s));
      else if (b.gate === "approved") this.spawn(b.id, () => this.pass(b.id, s));
    } else if (b.stage === "deploy") this.spawn(b.id, () => this.deploy(b.id));
    else if (b.stage === "watch" && (b.watch_next ?? 0) <= this.now()) this.spawn(b.id, () => this.watch(b.id));
  }

  private agentFor(b: Babysitter, role: Role, stage: WorkStage): Agent {
    const db = this.d.db;
    const found = db.agentFor(b.id, role, stage);
    if (found) return found;
    const a: Agent = { id: `${b.id}/${stage}/${role}`, babysitter: b.id, role, stage, round: 0, status: "idle", session: null, created: this.now() };
    db.insertAgent(a);
    return a;
  }

  /** Runs one agent turn, its prompt and answers kept in its own chat. */
  private async turn(a: Agent, round: number, spec: Omit<RunSpec, "role" | "resume" | "model">) {
    const db = this.d.db;
    const chapter = `Round ${round}`;
    db.updateAgent(a.id, { status: "running" });
    db.addMessage(a.id, "user", spec.prompt, [], this.now(), { chapter });
    const res = await this.d.runner.run(
      { ...spec, role: a.role, resume: db.agent(a.id)?.session ?? null, model: this.d.cfg.model },
      (text, tools) => db.addMessage(a.id, "assistant", text, tools, this.now(), { chapter }),
      (toolId, output) => db.setToolOutput(a.id, toolId, output),
    );
    db.updateAgent(a.id, { status: "idle", session: res.session });
    return res;
  }

  /** DEL-5..7: builder and verifier rounds, one pull request, then the gate. */
  private async work(id: string, stage: WorkStage): Promise<void> {
    const { db, cfg, forge, intents } = this.d;
    let b = db.babysitter(id)!;
    const r = this.repoOf(b);
    const intent = await intents.read(b.intent_path);
    if (!intent) throw new Error(`The intent file ${b.intent_path} is gone from the intents repo.`);
    const branch = `tc/${b.id}-${stage}`;
    const feedback = b.feedback;
    db.updateBabysitter(id, { status: "working", feedback: null, next: `The builder writes the ${WORD[stage]}` }, this.now());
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
      db.updateBabysitter(id, { next: round === 1 ? `The builder writes the ${WORD[stage]}` : `Round ${round}: the builder fixes the verifier's findings` }, this.now());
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
      db.updateBabysitter(id, { next: `Round ${round}: the verifier checks the ${WORD[stage]}` }, this.now());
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
    b = db.babysitter(id)!;
    const title = `${STAGE_LABEL[stage]}: ${b.title}`;
    const pr = await forge.publish(r, wt, branch, title, `${intent.title}\n\nIntent: \`${b.intent_path}\`\n\nOpened by Towercab.`, b.prs[stage] ?? null);
    await forge.comment(r, pr, `**Verifier report** (${round} round${round > 1 ? "s" : ""}, verdict: **${verdict}**)\n\n${report}`);
    const prs = { ...b.prs, [stage]: { num: pr.num, url: pr.url, verdict, rounds: round } };
    db.updateBabysitter(id, { prs }, this.now());
    const prRef: MessageRef = { kind: "pr", id: pr.url, label: `${STAGE_LABEL[stage]} #${pr.num}` };
    this.say(id, `${b.prs[stage] ? "Updated" : "Opened"} the ${WORD[stage]} pull request, with the verifier's report on it.`, prRef);
    const gate = GATE_OF[stage];
    if (verdict === "pass" && !needsOwner(gate, b.autonomy)) {
      this.say(id, `The ${WORD[stage]} passed the verifier after ${round} round${round > 1 ? "s" : ""}. At a${b.autonomy} gate ${gate} is mine, so I'm merging it.`);
      return this.pass(id, stage);
    }
    db.updateBabysitter(id, { gate: "waiting", status: "owner", next: `Approve the ${WORD[stage]} PR, or tell me what to change` }, this.now());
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
    const b = db.babysitter(id)!;
    const pr = b.prs[stage];
    if (!pr) throw new Error(`There is no ${stage} pull request to merge.`);
    db.updateBabysitter(id, { status: "working", next: `Merging the ${WORD[stage]}` }, this.now());
    await forge.merge(this.repoOf(b), pr, `tc/${b.id}-${stage}`, `${STAGE_LABEL[stage]}: ${b.title}`);
    for (const a of db.agents(id)) if (a.stage === stage && a.role !== "babysitter") db.updateAgent(a.id, { status: "finished" });
    const next = NEXT_OF[stage];
    db.updateBabysitter(id, { stage: next, gate: "none", status: next === "deploy" ? "waiting" : "working", next: next === "deploy" ? "Deploying" : `Starting the ${next}` }, this.now());
    this.say(id, `Merged the ${WORD[stage]}.`, { kind: "pr", id: pr.url, label: `${STAGE_LABEL[stage]} #${pr.num}` }, STAGE_LABEL[stage]);
    if (next === "deploy") return this.deploy(id);
    return this.work(id, next as WorkStage);
  }

  /** DEL-9: deploy runs by itself; the merge deploys when no command is set. */
  private async deploy(id: string): Promise<void> {
    const { db, forge } = this.d;
    const b = db.babysitter(id)!;
    const r = this.repoOf(b);
    db.updateBabysitter(id, { status: "waiting", next: "Deploying" }, this.now());
    if (r.deploy) {
      const dir = await forge.clone(r);
      const res = await sh(r.deploy, dir);
      if (!res.ok) throw new Error(`The deploy command failed: ${tail(res.err || res.out)}`);
    }
    if (!r.watch) {
      db.updateBabysitter(id, { stage: "done", status: "done", next: "Nothing left to do" }, this.now());
      this.say(id, `Deployed. This repo has no watch command, so there was nothing to watch: done.`);
      return;
    }
    const mins = r.watchMinutes ?? 10;
    db.updateBabysitter(id, { stage: "watch", status: "waiting", watch_until: this.now() + mins * 60_000, watch_next: this.now(), next: `Watching for ${mins} minutes` }, this.now());
    this.say(id, `Deployed. Watching it for ${mins} minutes.`);
  }

  /** DEL-9: one watch check; a failure rolls back and hands the decision to the owner. */
  private async watch(id: string): Promise<void> {
    const { db, forge } = this.d;
    const b = db.babysitter(id)!;
    const r = this.repoOf(b);
    const dir = await forge.clone(r);
    const res = await sh(r.watch!, dir, 5 * 60_000);
    if (res.ok) {
      if (this.now() >= (b.watch_until ?? 0)) {
        db.updateBabysitter(id, { stage: "done", status: "done", next: "Nothing left to do" }, this.now());
        this.say(id, `It stayed healthy through the watch. Done.`);
      } else db.updateBabysitter(id, { watch_next: this.now() + (r.watchEverySeconds ?? 60) * 1000 }, this.now());
      return;
    }
    let rolled = "No rollback command is set for this repo, so nothing was rolled back.";
    if (r.rollback) {
      const rb = await sh(r.rollback, dir);
      rolled = rb.ok ? "I rolled it back." : `The rollback failed too: ${tail(rb.err || rb.out)}`;
    }
    db.updateBabysitter(id, { stage: "rollback", status: "owner", next: "Decide what happens next" }, this.now());
    this.say(id, `The watch failed: ${tail(res.err || res.out)}\n\n${rolled} What should happen next?`);
  }

  // ---- The owner's side (DEL-8, DEL-10) ----

  statusText(b: Babysitter): string {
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

  /** DEL-18: a pull request of this intent on GitHub (or the local page), for the babysitter. */
  async readPr(id: string, which: string): Promise<string> {
    const b = this.d.db.babysitter(id);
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
    const b = this.d.db.babysitter(id);
    if (!b) return "No such intent.";
    const entry = Object.entries(b.prs).find(([st, p]) => st === which || p.url === which || STAGE_LABEL[st as WorkStage].toLowerCase().startsWith(which.toLowerCase()));
    if (!entry) return `There is no ${which} pull request to fix.`;
    const [stage, pr] = entry as [WorkStage, NonNullable<Babysitter["prs"][WorkStage]>];
    const ref = parsePrUrl(pr.url);
    const r = ref
      ? this.d.cfg.repos.find((x) => x.github?.toLowerCase() === ref.repo.toLowerCase())
      : this.d.cfg.repos.find((x) => pr.url.startsWith(`/pr/${encodeURIComponent(x.name)}/`));
    if (!r) return `${ref?.repo ?? pr.url} is not a repo in the config, so no builder can work on it.`;
    if (this.running.has(id)) return "Agents are already working on this intent; ask again when they're done.";
    this.d.db.updateBabysitter(id, { status: "working", next: `A builder fixes the ${WORD[stage]} pull request's CI` }, this.now());
    this.spawn(id, async () => {
      const { db, forge } = this.d;
      const branch = ref
        ? ((await this.d.github?.head(pr.url)) ?? `tc/${id}-${stage}`)
        : (forge.localPr(r.name, pr.num)?.branch ?? `tc/${id}-${stage}`);
      const checks = await this.readPr(id, pr.url);
      const builder = this.agentFor(db.babysitter(id)!, "builder", stage);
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
      const now = db.babysitter(id)!;
      db.updateBabysitter(id, { status: now.gate === "waiting" ? "owner" : now.held ? "waiting" : "working", next: now.gate === "waiting" ? `Approve the ${WORD[stage]} PR, or tell me what to change` : now.next }, this.now());
    });
    return `A builder is on it: it works on the ${WORD[stage]} pull request's branch and pushes the fix there.`;
  }

  /** DEL-16: the owner lets a held babysitter go on. */
  start(id: string): string {
    const b = this.d.db.babysitter(id);
    if (!b) return "No such intent.";
    if (!b.held) return "It isn't held; it's already going.";
    if (b.gate === "waiting") {
      this.d.db.updateBabysitter(id, { held: 0 }, this.now());
      return "It's yours to approve now: it waits at the gate. Approve it, or tell me what to change.";
    }
    this.d.db.updateBabysitter(id, { held: 0, status: "working", next: b.stage === "intent" ? "Starting the spec" : `Going on with the ${STAGE_LABEL[b.stage].toLowerCase()}` }, this.now());
    this.say(id, "Starting.");
    this.step(this.d.db.babysitter(id)!);
    return "Started.";
  }

  approve(id: string): string {
    const b = this.d.db.babysitter(id);
    if (!b) return "No such intent.";
    if (b.gate !== "waiting") return "Nothing is waiting at a gate right now.";
    this.d.db.updateBabysitter(id, { gate: "approved", status: "working", next: "Merging", held: 0 }, this.now());
    this.step(this.d.db.babysitter(id)!);
    return `Approved: merging the ${b.stage} and moving on.`;
  }

  requestChanges(id: string, feedback: string): string {
    const b = this.d.db.babysitter(id);
    if (!b) return "No such intent.";
    if (b.gate !== "waiting") return "Nothing is waiting at a gate right now, so there is nothing to change yet.";
    this.d.db.updateBabysitter(id, { gate: "none", feedback, status: "working", next: "The builder makes your changes" }, this.now());
    this.step(this.d.db.babysitter(id)!);
    return `Sent to the builder. The verifier checks it again before it comes back to you.`;
  }

  retry(id: string): string {
    const b = this.d.db.babysitter(id);
    if (!b?.note) return "Nothing failed, so there is nothing to retry.";
    this.d.db.updateBabysitter(id, { note: null, status: "working", next: "Trying again" }, this.now());
    this.step(this.d.db.babysitter(id)!);
    return "Trying again.";
  }

  close(id: string): string {
    this.d.db.updateBabysitter(id, { status: "done", note: null, next: "Closed by you" }, this.now());
    return "Closed.";
  }

  /** CHAT-3: the owner writes to a babysitter; it answers through its own Claude session. */
  talk(id: string, text: string): Promise<void> {
    const db = this.d.db;
    db.addMessage(id, "user", text, [], this.now(), { chapter: this.chapterOf(id) });
    return this.chats.with(id, async () => {
      const b = db.babysitter(id);
      if (!b) throw new Error("No such intent.");
      const tools: OwnTool[] = [
        { name: "get_status", description: "Where the intent stands now.", args: [], handler: async () => this.statusText(db.babysitter(id)!) },
        {
          name: "github_pr",
          description: "Read a pull request of this intent on GitHub: state, merge state, every check, and the checks its base branch requires (spotting ones that never report). pr: spec, plan, build, a pull request URL, or empty for all.",
          args: ["pr"],
          handler: async (a) => this.readPr(id, a.pr ?? ""),
        },
        { name: "github_log", description: "Read the failed steps' log of a GitHub Actions run or job, by its URL.", args: ["url"], handler: async (a) => this.d.github?.log(a.url ?? "") ?? "GitHub reading is off." },
        {
          name: "fix_ci",
          description: "The owner asks for a pull request's failing or stuck CI to be fixed: a builder works on that pull request's branch and pushes. pr: spec, plan, build or its URL; problem: what is wrong, in the owner's words plus what you read.",
          args: ["pr", "problem"],
          handler: async (a) => this.fixCi(id, a.pr ?? "", a.problem ?? ""),
        },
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
            role: "babysitter",
            cwd: join(this.d.cfg.dataDir),
            system: BABYSITTER_SYSTEM,
            prompt: `${text}\n\n<state>\n${this.statusText(b)}\n</state>`,
            resume: b.session,
            model: this.d.cfg.model,
            tools,
          },
          (t, calls) => db.addMessage(id, "assistant", t, calls, this.now(), { chapter: this.chapterOf(id) }),
          (toolId, output) => db.setToolOutput(id, toolId, output),
        );
        db.updateBabysitter(id, { session: res.session }, this.now());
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

const firstLine = (s: string) => {
  const l = s.trim().split("\n")[0] ?? "";
  return l.length > 200 ? `${l.slice(0, 200)}…` : l;
};

const tail = (s: string) => s.trim().split("\n").slice(-8).join("\n").slice(-1500);
