// DEL-5, DEL-10, DEL-14: running an agent, through the Claude Agent SDK or as a scripted stand-in.

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { createSdkMcpServer, query, tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import type { ChatTool, Role } from "./types.ts";

/** A tool the babysitter can call: its handler answers in words. */
export interface OwnTool {
  name: string;
  description: string;
  /** Names of string arguments it takes. */
  args: string[];
  handler: (args: Record<string, string>) => Promise<string>;
}

export interface RunSpec {
  role: Role;
  cwd: string;
  system: string;
  prompt: string;
  resume: string | null;
  model: string;
  /** For the verifier: the JSON schema its answer must follow. */
  schema?: Record<string, unknown>;
  /** For the babysitter: its only tools (DEL-10). */
  tools?: OwnTool[];
  /** For the fake runner: what the stand-in does. */
  fake?: { stage: string; round: number; intent: string };
}

export interface RunResult {
  session: string;
  text: string;
  structured: unknown;
  cost: number;
}

export type OnMessage = (text: string, tools: ChatTool[]) => void;

export interface Runner {
  run(spec: RunSpec, onMessage: OnMessage): Promise<RunResult>;
}

const brief = (input: unknown): string => {
  const s = JSON.stringify(input ?? {});
  return s.length > 300 ? `${s.slice(0, 300)}…` : s;
};

const inside = (cwd: string, p: unknown) => typeof p === "string" && !relative(cwd, resolve(cwd, p)).startsWith("..");

/** The real thing: one Claude Agent SDK session per agent, resumed between rounds. */
export class SdkRunner implements Runner {
  async run(spec: RunSpec, onMessage: OnMessage): Promise<RunResult> {
    const ownTools = spec.tools ?? [];
    const server = ownTools.length
      ? createSdkMcpServer({
          name: "bs",
          version: "1.0.0",
          tools: ownTools.map((t) =>
            tool(t.name, t.description, Object.fromEntries(t.args.map((a) => [a, z.string()])), async (args) => ({
              content: [{ type: "text" as const, text: await t.handler(args as Record<string, string>) }],
            })),
          ),
        })
      : null;
    const builder = spec.role === "builder";
    const q = query({
      prompt: spec.prompt,
      options: {
        cwd: spec.cwd,
        model: spec.model,
        resume: spec.resume ?? undefined,
        systemPrompt:
          spec.role === "babysitter" ? spec.system : { type: "preset", preset: "claude_code", append: spec.system },
        settingSources: spec.role === "babysitter" ? [] : ["project"],
        ...(spec.role === "babysitter"
          ? { tools: [], allowedTools: ownTools.map((t) => `mcp__bs__${t.name}`) }
          : {
              tools: builder
                ? ["Read", "Edit", "Write", "Glob", "Grep", "Bash", "TodoWrite"]
                : ["Read", "Glob", "Grep", "Bash"],
              // DEL-5: the builder edits only inside its worktree; commands run in the SDK's sandbox.
              sandbox: { enabled: true, autoAllowBashIfSandboxed: true },
              canUseTool: async (name: string, input: Record<string, unknown>) => {
                if (["Edit", "Write"].includes(name) && !(builder && inside(spec.cwd, input.file_path)))
                  return { behavior: "deny" as const, message: "Only files inside your worktree may be changed." };
                return { behavior: "allow" as const, updatedInput: input };
              },
            }),
        ...(server ? { mcpServers: { bs: server } } : {}),
        ...(spec.schema ? { outputFormat: { type: "json_schema" as const, schema: spec.schema } } : {}),
      },
    });
    let res: RunResult = { session: spec.resume ?? "", text: "", structured: undefined, cost: 0 };
    for await (const m of q) {
      if (m.type === "assistant" && !m.parent_tool_use_id) {
        let text = "";
        const tools: ChatTool[] = [];
        for (const b of m.message.content) {
          if (b.type === "text" && b.text.trim()) text += (text ? "\n\n" : "") + b.text.trim();
          if (b.type === "tool_use") tools.push({ name: b.name.replace(/^mcp__bs__/, ""), input: brief(b.input) });
        }
        if (text || tools.length) onMessage(text, tools);
        res.session = m.session_id;
      } else if (m.type === "result") {
        res = {
          session: m.session_id,
          text: m.subtype === "success" ? m.result : "",
          structured: m.subtype === "success" ? m.structured_output : undefined,
          cost: m.total_cost_usd,
        };
        if (m.subtype !== "success") throw new Error(`The ${spec.role} stopped: ${m.subtype}.`);
      }
    }
    return res;
  }
}

/**
 * DEL-14: a scripted stand-in. The builder writes a file for its stage; the verifier asks for changes in
 * round 1 and passes from round 2 (unless `verdicts` says otherwise); the babysitter acts on plain words.
 */
export class FakeRunner implements Runner {
  calls: RunSpec[] = [];
  verdicts: (stage: string, round: number) => "pass" | "changes";
  /** How long each stand-in takes, so the page can be watched (0 in tests). */
  delayMs: number;
  constructor(verdicts?: (stage: string, round: number) => "pass" | "changes", delayMs = 0) {
    this.verdicts = verdicts ?? ((_s, r) => (r >= 2 ? "pass" : "changes"));
    this.delayMs = delayMs;
  }

  async run(spec: RunSpec, onMessage: OnMessage): Promise<RunResult> {
    this.calls.push(spec);
    if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs));
    const session = spec.resume ?? `fake-${spec.role}-${this.calls.length}`;
    const f = spec.fake ?? { stage: "spec", round: 1, intent: "x" };
    if (spec.role === "builder") {
      const file =
        f.stage === "spec" ? `specs/${f.intent}.md` : f.stage === "plan" ? `plans/${f.intent}.md` : `src/${f.intent}.txt`;
      const p = join(spec.cwd, file);
      mkdirSync(dirname(p), { recursive: true });
      writeFileSync(p, `# ${f.stage} for ${f.intent}\n\nRound ${f.round}.\n`);
      onMessage(`I wrote ${file}.`, [{ name: "Write", input: JSON.stringify({ file_path: file }) }]);
      return { session, text: `Wrote ${file}.`, structured: undefined, cost: 0 };
    }
    if (spec.role === "verifier") {
      const verdict = this.verdicts(f.stage, f.round);
      const out = {
        verdict,
        findings: verdict === "pass" ? "" : "The acceptance criteria are not testable yet.",
        report: `Round ${f.round}: ${verdict === "pass" ? "matches the intent" : "needs changes"}.`,
      };
      onMessage(out.report, [{ name: "Read", input: "{}" }]);
      return { session, text: JSON.stringify(out), structured: out, cost: 0 };
    }
    // Babysitter: "approve", "change …" or anything else for the status.
    const say = spec.prompt.split("\n")[0] ?? "";
    const t = (n: string) => spec.tools?.find((x) => x.name === n);
    let text: string;
    if (/^(approve|yes|ok|go)\b/i.test(say) && t("approve_gate")) text = await t("approve_gate")!.handler({});
    else if (/^change\b/i.test(say) && t("request_changes"))
      text = await t("request_changes")!.handler({ feedback: say.replace(/^change\s*/i, "") });
    else text = (await t("get_status")?.handler({})) ?? "Nothing to report.";
    onMessage(text, []);
    return { session, text, structured: undefined, cost: 0 };
  }
}
