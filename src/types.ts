// DEL-3, DEL-4, DEL-11: stages, gates, autonomy and statuses.

export const STAGES = ["intent", "spec", "plan", "build", "deploy", "watch", "done", "rollback"] as const;
export type Stage = (typeof STAGES)[number];

/** The stages a builder and a verifier work on, each ending at a gate. */
export const WORK_STAGES = ["spec", "plan", "build"] as const;
export type WorkStage = (typeof WORK_STAGES)[number];

/** DEL-4: the gate at the end of each work stage. */
export const GATE_OF: Record<WorkStage, 1 | 2 | 3> = { spec: 1, plan: 2, build: 3 };
export const NEXT_OF: Record<WorkStage, Stage> = { spec: "plan", plan: "build", build: "deploy" };

/** DEL-4: an intent at autonomy aN stops at gate N; a4 never stops. */
export function needsOwner(gate: number, autonomy: number): boolean {
  return gate >= autonomy;
}

/** DEL-11: the delegator's status. */
export type Status = "owner" | "working" | "waiting" | "done";
export type AgentStatus = "running" | "finished" | "failed" | "idle";
export type Role = "delegator" | "builder" | "verifier" | "investigator";

export const STATUS_EMOJI: Record<Status, string> = { owner: "👉", working: "🤖", waiting: "💤", done: "✅" };
export const AGENT_EMOJI: Record<AgentStatus, string> = { running: "🤖", finished: "✅", failed: "❌", idle: "💤" };

export const STAGE_LABEL: Record<Stage, string> = {
  intent: "Intent",
  spec: "Spec",
  plan: "Plan",
  build: "Build & MR",
  deploy: "Deploy",
  watch: "Watch",
  done: "Done",
  rollback: "Rollback",
};

export interface PrInfo {
  num: number;
  url: string;
  /** null for a pull request opened before this Towercab (imported). */
  verdict: "pass" | "changes" | null;
  rounds: number;
}

export interface Delegator {
  id: string;
  intent_path: string;
  repo: string;
  title: string;
  short: string;
  kind: string;
  autonomy: number;
  stage: Stage;
  status: Status;
  /** At a gate: "waiting" for the owner, "approved", or "none" while the stage works. */
  gate: "none" | "waiting" | "approved";
  next: string;
  session: string | null;
  prs: Partial<Record<WorkStage, PrInfo>>;
  feedback: string | null;
  watch_until: number | null;
  watch_next: number | null;
  note: string | null;
  /** DEL-20: side work the delegator delegated, in any configured repo. */
  tasks: Task[];
  /** DEL-16: 1 while the delegator waits for the owner to say "start" before it does anything. */
  held: number;
  created: number;
  updated: number;
}

/** DEL-20: a piece of work the delegator handed to a builder outside the intent's own stages. */
export interface Task {
  n: number;
  repo: string;
  title: string;
  text: string;
  branch: string;
  pr: PrInfo | null;
  status: "working" | "waiting" | "merged" | "done" | "failed";
}

export interface Agent {
  id: string;
  delegator: string;
  role: Role;
  /** A stage, or `task-<n>` for delegated work. */
  stage: string | null;
  round: number;
  status: AgentStatus;
  session: string | null;
  created: number;
}

/** DEL-24: an agent's request for a connector's tools. */
export interface ConnectorRequest {
  id: number;
  delegator: string;
  agent: string;
  role: Role;
  connector: string;
  tools: string[];
  why: string;
  /** Tools among them that change things (only builders may ask for those). */
  writes: string[];
  status: "pending" | "allowed" | "denied";
  /** Told to the agent: a denied request is told on its next turn (DEL-25). */
  told: number;
  at: number;
}

/** DEL-25: a tool of a connector the owner allowed for a role. */
export interface Permit {
  role: Role;
  connector: string;
  tool: string;
  at: number;
}

export interface ChatTool {
  id?: string;
  name: string;
  input: string;
  /** What the tool answered, once it has. */
  output?: string;
}

/** CHAT-9: a message can point at a sub-agent's chat or a pull request. */
export interface MessageRef {
  kind: "agent" | "pr" | "request";
  /** The agent id, the pull request's URL, or the request's id. */
  id: string;
  label: string;
}

export interface Message {
  id: number;
  agent: string;
  role: "user" | "assistant";
  text: string;
  tools: ChatTool[];
  /** CHAT-8: the chapter it belongs to: a stage in a delegator's chat, a round in a sub-agent's. */
  chapter: string | null;
  ref: MessageRef | null;
  at: number;
}
