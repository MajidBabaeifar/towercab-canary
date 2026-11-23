// CHAT-1, CHAT-2, CHAT-4: what the page shows, shaped on the server.

import type { Db } from "./db.ts";
import { AGENT_EMOJI, type Delegator, STAGE_LABEL, STATUS_EMOJI, type Stage, type Status } from "./types.ts";

export interface TreeAgent {
  id: string;
  label: string;
  emoji: string;
}
export interface TreeDelegator {
  id: string;
  label: string;
  emoji: string;
  status: Status;
  stage: string;
  agents: TreeAgent[];
}
export interface TreeSection {
  status: Status;
  label: string;
  emoji: string;
  delegators: TreeDelegator[];
}
export interface TreeRepo {
  repo: string;
  waiting: number;
  sections: TreeSection[];
}

/** A stage's label, or "Task 2" for delegated work. */
export function stageName(s: string | null): string {
  if (!s) return "";
  if (s === "investigate") return "Questions";
  const t = /^task-(\d+)$/.exec(s);
  return t ? `Task ${t[1]}` : (STAGE_LABEL[s as Stage] ?? s);
}

const SECTION_LABEL: Record<Status, string> = { owner: "Waiting on you", working: "Working", waiting: "Waiting", done: "Done" };
const ORDER: Status[] = ["owner", "working", "waiting", "done"];

/** CHAT-1: repo → status section → delegator → its builders and verifiers. */
export function tree(db: Db): TreeRepo[] {
  const repos = new Map<string, Delegator[]>();
  for (const b of db.delegators()) repos.set(b.repo || "(no repo)", [...(repos.get(b.repo || "(no repo)") ?? []), b]);
  const agents = db.agents();
  return [...repos.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([repo, bs]) => ({
      repo,
      waiting: bs.filter((b) => b.status === "owner").length,
      sections: ORDER.map((status) => ({
        status,
        label: SECTION_LABEL[status],
        emoji: STATUS_EMOJI[status],
        delegators: bs
          .filter((b) => b.status === status)
          .sort((x, y) => y.updated - x.updated)
          .map((b) => ({
            id: b.id,
            label: b.short || b.title,
            emoji: STATUS_EMOJI[b.status],
            status: b.status,
            stage: STAGE_LABEL[b.stage],
            agents: agents
              .filter((a) => a.delegator === b.id && a.role !== "delegator")
              .map((a) => ({
                id: a.id,
                label:
                  a.role === "investigator"
                    ? `Investigator${a.round ? ` · ${a.round} question${a.round > 1 ? "s" : ""}` : ""}`
                    : `${a.role === "builder" ? "Builder" : "Verifier"} · ${stageName(a.stage)}${a.round ? ` · r${a.round}` : ""}`,
                emoji: AGENT_EMOJI[a.status],
              })),
          })),
      })).filter((s) => s.delegators.length),
    }));
}

export interface Header {
  delegator: string;
  title: string;
  short: string;
  repo: string;
  kind: string;
  autonomy: number;
  stage: Stage;
  status: Status;
  emoji: string;
  next: string;
  gate: string;
  note: string | null;
  track: { key: Stage; label: string; state: "done" | "current" | "todo" | "failed" }[];
  prs: { key: string; stage: string; num: number; url: string; verdict: string | null; rounds: number }[];
  held: boolean;
  /** For a sub-agent: what it is. */
  agent: { id: string; role: string; stage: string | null; round: number; emoji: string; status: string } | null;
}

const TRACK: Stage[] = ["intent", "spec", "plan", "build", "deploy", "watch", "done"];

/** CHAT-4: the header over a chat, for a delegator or one of its agents. */
export function header(db: Db, agentId: string): Header | null {
  const a = db.agent(agentId);
  if (!a) return null;
  const b = db.delegator(a.delegator);
  if (!b) return null;
  const at = b.stage === "rollback" ? TRACK.indexOf("watch") : TRACK.indexOf(b.stage);
  const track = TRACK.map((key, i) => ({
    key,
    label: STAGE_LABEL[key],
    state: (i < at || b.stage === "done" ? "done" : i === at ? "current" : "todo") as "done" | "current" | "todo" | "failed",
  }));
  if (b.stage === "rollback") track[track.length - 1] = { key: "rollback", label: STAGE_LABEL.rollback, state: "failed" };
  return {
    delegator: b.id,
    title: b.title,
    short: b.short,
    repo: b.repo,
    kind: b.kind,
    autonomy: b.autonomy,
    stage: b.stage,
    status: b.status,
    emoji: STATUS_EMOJI[b.status],
    next: b.next,
    gate: b.gate,
    note: b.note,
    held: Boolean(b.held),
    track,
    prs: [
      ...Object.entries(b.prs).map(([stage, p]) => ({ key: stage, stage: STAGE_LABEL[stage as Stage], ...p })),
      // DEL-20: delegated tasks' pull requests, after the intent's own.
      ...b.tasks.flatMap((t) => (t.pr ? [{ key: `task-${t.n}`, stage: `Task ${t.n}${t.status === "merged" ? " (merged)" : ""}`, ...t.pr }] : [])),
    ],
    agent: a.role === "delegator" ? null : { id: a.id, role: a.role, stage: stageName(a.stage), round: a.round, emoji: AGENT_EMOJI[a.status], status: a.status },
  };
}
