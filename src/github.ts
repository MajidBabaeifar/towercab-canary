// DEL-18: what the babysitter can read on GitHub: a pull request with its checks and the branch's required
// checks, and the log of a failed job. Read only; everything goes through `gh`.

import { run as realRun } from "./exec.ts";

export type Run = (cmd: string, args: string[]) => Promise<string>;

export interface PrRef {
  repo: string;
  num: number;
}

export function parsePrUrl(url: string): PrRef | null {
  const m = /github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/.exec(url);
  return m ? { repo: m[1]!, num: Number(m[2]) } : null;
}

interface Check {
  __typename?: string;
  name?: string;
  context?: string;
  status?: string;
  conclusion?: string;
  state?: string;
  startedAt?: string;
  completedAt?: string;
  detailsUrl?: string;
  targetUrl?: string;
}

export interface PrJson {
  title?: string;
  state?: string;
  mergeable?: string;
  mergeStateStatus?: string;
  reviewDecision?: string;
  headRefName?: string;
  baseRefName?: string;
  statusCheckRollup?: Check[];
}

const hours = (from: string | undefined, now: number) => (from ? (now - Date.parse(from)) / 3_600_000 : 0);

/**
 * A plain account of a pull request: its state, each check, and any required check that never reported,
 * which GitHub shows as "Expected — waiting for status" and looks like a check that runs forever.
 */
export function summarizePr(pr: PrJson, required: string[], now = Date.now()): string {
  const checks = pr.statusCheckRollup ?? [];
  const lines = checks.map((c) => {
    const name = c.name ?? c.context ?? "?";
    const done = c.status ? c.status === "COMPLETED" : Boolean(c.state && c.state !== "PENDING");
    const result = (c.conclusion ?? c.state ?? "").toLowerCase();
    const link = c.detailsUrl ?? c.targetUrl ?? "";
    if (!done) return `- ${name}: running for ${hours(c.startedAt, now).toFixed(1)} h ${link}`;
    return `- ${name}: ${result}${result === "failure" || result === "timed_out" || result === "cancelled" ? ` (log: ${link})` : ""}`;
  });
  const reported = new Set(checks.map((c) => c.name ?? c.context));
  const missing = required.filter((r) => !reported.has(r));
  const out = [
    `${pr.title ?? "Pull request"}: ${pr.state?.toLowerCase()}, merge state ${pr.mergeStateStatus?.toLowerCase() ?? "unknown"}, mergeable ${pr.mergeable?.toLowerCase() ?? "unknown"}${pr.reviewDecision ? `, review ${pr.reviewDecision.toLowerCase()}` : ""}.`,
    `Branch ${pr.headRefName} → ${pr.baseRefName}.`,
    checks.length ? `Checks:\n${lines.join("\n")}` : "No checks ran.",
    required.length ? `The base branch requires: ${required.join(", ")}.` : "The base branch requires no checks.",
  ];
  if (missing.length)
    out.push(
      `Never reported: ${missing.join(", ")}. GitHub shows these as "Expected — waiting for status", so the pull request looks like it is still running, but nothing will ever report them: no job in the workflows has that name. The fix is on the base branch, not in this pull request: give a job that name (a gate job that needs the others), or change the ruleset to require a check that exists.`,
    );
  return out.join("\n");
}

export class GitHubReader {
  private run: Run;
  constructor(run: Run = (c, a) => realRun(c, a, undefined, 60_000)) {
    this.run = run;
  }

  /** The required status checks of a branch, from its rulesets and its classic protection. */
  async required(repo: string, branch: string): Promise<string[]> {
    const names = new Set<string>();
    const rules = await this.run("gh", ["api", `repos/${repo}/rules/branches/${branch}`]).catch(() => "[]");
    for (const r of JSON.parse(rules) as { type: string; parameters?: { required_status_checks?: { context: string }[] } }[])
      if (r.type === "required_status_checks") for (const c of r.parameters?.required_status_checks ?? []) names.add(c.context);
    const classic = await this.run("gh", ["api", `repos/${repo}/branches/${branch}/protection/required_status_checks`]).catch(() => "");
    if (classic) for (const c of (JSON.parse(classic) as { contexts?: string[] }).contexts ?? []) names.add(c);
    return [...names];
  }

  async pr(url: string): Promise<string> {
    const ref = parsePrUrl(url);
    if (!ref) return `${url} is not a GitHub pull request, so there is nothing on GitHub to read.`;
    const fields = "title,state,mergeable,mergeStateStatus,reviewDecision,headRefName,baseRefName,statusCheckRollup";
    const pr = JSON.parse(await this.run("gh", ["pr", "view", String(ref.num), "--repo", ref.repo, "--json", fields])) as PrJson;
    return summarizePr(pr, await this.required(ref.repo, pr.baseRefName ?? "main"));
  }

  /** The branch a pull request comes from. */
  async head(url: string): Promise<string | null> {
    const ref = parsePrUrl(url);
    if (!ref) return null;
    const out = await this.run("gh", ["pr", "view", String(ref.num), "--repo", ref.repo, "--json", "headRefName"]);
    return (JSON.parse(out) as { headRefName?: string }).headRefName ?? null;
  }

  /** The failed steps' log of a job or run (its Actions URL), last 150 lines. */
  async log(url: string): Promise<string> {
    const m = /github\.com\/([^/]+\/[^/]+)\/actions\/runs\/(\d+)(?:\/job\/(\d+))?/.exec(url);
    if (!m) return `${url} is not a GitHub Actions run or job.`;
    const args = ["run", "view", m[2]!, "--repo", m[1]!, "--log-failed", ...(m[3] ? ["--job", m[3]] : [])];
    const out = await this.run("gh", args).catch((e: Error) => e.message);
    const lines = out.trim().split("\n");
    return lines.length ? lines.slice(-150).join("\n") : "No failed steps in that run.";
  }
}
