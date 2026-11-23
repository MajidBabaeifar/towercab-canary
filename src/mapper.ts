// DEL-15: intents written for the earlier Towercab, mapped onto this one.
//
// That format keeps one folder per intent, `intents/<id>-<slug>/intent.md` (with `plan.md` beside it),
// a `# Intent: <title>` heading, the scores `u`/`i`/`a` (a1..a5) and, once started, `stage`
// (spec|plan|code|done|dropped), `waiting`, `spec_pr`, `plan_pr` and `pr`.

import type { PrInfo, Stage, WorkStage } from "./types.ts";

/** Where an intent already stands, when it was started before this Towercab. */
export interface ImportedState {
  stage: Stage;
  /** What the owner was asked to do, if anything. */
  waiting: string | null;
  /** True when the owner was asked to approve the stage's pull request. */
  atGate: boolean;
  prs: Partial<Record<WorkStage, PrInfo>>;
  /** Priority `2i + u` under 7: the owner parked it. */
  parked: boolean;
  priority: number;
  closed: boolean;
}

export type FrontMatter = Record<string, string>;

/** The earlier format: a folder per intent, or the scores `u`/`i` in the front matter. */
export function isEarlierFormat(path: string, fm: FrontMatter): boolean {
  return /\/intent\.md$/.test(path) || ("u" in fm && "i" in fm);
}

/** Old a1..a5 → new a1..a4: the gates line up (a1 spec, a2 plan, a3 merge); a4 and a5 never stop. */
export function mapAutonomy(a: string | undefined): number {
  const n = Number(String(a ?? "2").replace(/^a/i, ""));
  return Number.isFinite(n) ? Math.min(4, Math.max(1, Math.round(n))) : 2;
}

const STAGE: Record<string, Stage> = { spec: "spec", plan: "plan", code: "build", maintain: "build", done: "done", dropped: "done" };

function pr(url: string | undefined): PrInfo | undefined {
  if (!url) return undefined;
  return { num: Number(/\/(?:pull|merge_requests)\/(\d+)/.exec(url)?.[1] ?? 0), url, verdict: null, rounds: 0 };
}

export function mapState(fm: FrontMatter): ImportedState {
  const u = Number(fm.u ?? 3);
  const i = Number(fm.i ?? 3);
  const priority = 2 * (Number.isFinite(i) ? i : 3) + (Number.isFinite(u) ? u : 3);
  const stage: Stage = fm.stage ? (STAGE[fm.stage] ?? "intent") : "intent";
  const waiting = fm.waiting || null;
  const prs: Partial<Record<WorkStage, PrInfo>> = {};
  const s = pr(fm.spec_pr);
  const p = pr(fm.plan_pr);
  const c = pr(fm.pr);
  if (s) prs.spec = s;
  if (p) prs.plan = p;
  if (c) prs.build = c;
  return {
    stage,
    waiting,
    atGate: Boolean(waiting && /^approve\b|^merge\b/i.test(waiting)),
    prs,
    parked: priority < 7,
    priority,
    closed: fm.stage === "dropped",
  };
}

/** The title from `# Intent: <title>` (or any first heading). */
export function earlierTitle(body: string): string | null {
  const h = /^#\s+(.+)$/m.exec(body)?.[1];
  return h ? h.replace(/^intent:\s*/i, "").trim() : null;
}

/** The intent's id: its folder for `<folder>/intent.md`, else the file name. */
export function intentId(path: string): string {
  const m = /([^/]+)\/intent\.md$/.exec(path);
  return (m ? m[1]! : path.replace(/^.*\//, "").replace(/\.md$/, "")) || "intent";
}
