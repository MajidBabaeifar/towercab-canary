// DEL-5, DEL-10, DEL-14: running an agent, through the Claude Agent SDK or as a scripted stand-in.

import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { createSdkMcpServer, query, tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import type { ChatTool, Role } from "./types.ts";

/** A tool the delegator can call: its handler answers in words. */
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
  /** Towercab's own tools: all the delegator has (DEL-10); `request_connector` for the others (DEL-24). */
  tools?: OwnTool[];
  /** DEL-24: connector tools the owner allowed for this role; everything else of those connectors stays out. */
  connectors?: { key: string; url: string; id: string; allowed: string[]; all: string[] }[];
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
/** CHAT-10: what a tool answered, by the id of its call. */
export type OnToolResult = (toolId: string, output: string) => void;

export interface Runner {
  run(spec: RunSpec, onMessage: OnMessage, onToolResult?: OnToolResult): Promise<RunResult>;
  /** DEL-17: a 2–3 word name for an intent title. */
  shortTitle?(title: string, model: string): Promise<string>;
}

const clip = (s: string, n = 4000) => (s.length > n ? `${s.slice(0, n)}\n… (${s.length - n} more characters)` : s);

function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content))
    return content.map((c: { type?: string; text?: string }) => (c.type === "text" ? (c.text ?? "") : `[${c.type}]`)).join("\n");
  return "";
}

/** Falls back to the first words of a title, without the product name when it leads. */
export function fallbackShort(title: string, repo = ""): string {
  let words = title.replace(/^intent:\s*/i, "").replace(/[:.,]/g, " ").split(/\s+/).filter(Boolean);
  if (repo && words.length > 3 && words[0]!.toLowerCase().replace(/'s$/, "") === repo.toLowerCase()) words = words.slice(1);
  const small = new Set(["a", "an", "the", "me", "my", "i", "can", "it", "its", "and", "of", "to", "for", "on", "in"]);
  const keep = words.filter((w, i) => i === 0 || !small.has(w.toLowerCase())).slice(0, 3);
  const s = keep.join(" ");
  return s.charAt(0).toUpperCase() + s.slice(1);
}

const brief = (input: unknown): string => {
  const s = JSON.stringify(input ?? {});
  return s.length > 300 ? `${s.slice(0, 300)}…` : s;
};

/** Hosts sandboxed commands may reach: GitHub, and the package registries builds need. */
export const NETWORK = [
  "github.com", "api.github.com", "*.githubusercontent.com", "ghcr.io",
  "registry.npmjs.org", "pypi.org", "files.pythonhosted.org", "crates.io", "static.crates.io", "index.crates.io", "proxy.golang.org",
];

/**
 * DEL-21: a command that changes something (on GitHub, in git, on disk outside the delegator's folder).
 * The delegator reads freely but hands every change to a builder.
 */
export function isWriteCommand(cmd: string): boolean {
  const c = ` ${cmd.replace(/\s+/g, " ")} `;
  return (
    / gh (pr|issue) (create|edit|close|reopen|merge|comment|review|ready|lock|unlock|delete|update-branch)\b/.test(c) ||
    / gh (repo|release|label|secret|variable|workflow|run|ruleset|gist|project) (create|edit|delete|rename|archive|set|remove|enable|disable|run|rerun|cancel|fork|sync|upload|clone)\b/.test(c) ||
    / gh api .*(-X|--method) ?(POST|PUT|PATCH|DELETE)\b/i.test(c) ||
    / gh api .*( -f | -F | --field | --raw-field | --input )/.test(c) ||
    / git (push|commit|merge|rebase|reset|tag|branch -[dD]|checkout|switch|stash|cherry-pick|revert|am|apply)\b/.test(c) ||
    /(^|[;&|] *| )(rm|mv|cp|tee|chmod|chown|truncate|dd|kill|pkill|systemctl|docker|ssh|scp|curl .*-X ?(POST|PUT|PATCH|DELETE))\b/.test(c) ||
    /[^>]>{1,2} *[^&\s]/.test(c.replace(/\d?>&\d|\d?>\s*\/dev\/null/g, ""))
  );
}

const inside = (cwd: string, p: unknown) => typeof p === "string" && !relative(cwd, resolve(cwd, p)).startsWith("..");

/**
 * DEL-21: the owner's GitHub login, read once from `gh` and handed to agents as GH_TOKEN, since sandboxed commands
 * cannot reach the keyring where `gh` keeps it. Never logged or written anywhere.
 */
let ghToken: string | null | undefined;
function agentEnv(): Record<string, string> {
  if (ghToken === undefined) {
    try {
      ghToken = execFileSync("gh", ["auth", "token"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || null;
    } catch {
      ghToken = null;
    }
  }
  const env = Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => e[1] !== undefined));
  return ghToken ? { ...env, GH_TOKEN: ghToken } : env;
}

/**
 * DEL-23: agents get only the servers Towercab passes. Without this every session also loads the owner's claude.ai
 * connectors (Notion, Gmail, Railway…): about 250 tool descriptions, some 200k tokens on every turn, and access no
 * agent needs. A connector the owner allowed is passed explicitly (DEL-24).
 */
export const ISOLATED = { strictMcpConfig: true } as const;

/** The real thing: one Claude Agent SDK session per agent, resumed between rounds. */
export class SdkRunner implements Runner {
  async shortTitle(title: string, model: string): Promise<string> {
    const q = query({
      prompt: `Name this piece of work in 2 or 3 plain words, like "Dark mode" or "Login email bug". Answer with the words only.\n\n${title}`,
      options: { model, tools: [], settingSources: [], maxTurns: 1, ...ISOLATED },
    });
    let out = "";
    for await (const m of q) if (m.type === "result" && m.subtype === "success") out = m.result;
    const s = out.trim().replace(/^["'`]|["'`.]$/g, "").split("\n")[0]!.trim();
    if (!s || s.split(/\s+/).length > 5) throw new Error("No usable short title.");
    return s;
  }

  async run(spec: RunSpec, onMessage: OnMessage, onToolResult?: OnToolResult): Promise<RunResult> {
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
        env: agentEnv(),
        ...ISOLATED,
        resume: spec.resume ?? undefined,
        systemPrompt:
          spec.role === "delegator" ? spec.system : { type: "preset", preset: "claude_code", append: spec.system },
        settingSources: spec.role === "builder" || spec.role === "verifier" ? ["project"] : [],
        ...(spec.role === "delegator"
          ? // DEL-10: the delegator has only its own tools; reading is the investigator's job.
            { tools: [], allowedTools: ownTools.map((t) => `mcp__bs__${t.name}`) }
          : spec.role === "investigator"
            ? {
                // DEL-21: reads anything (files, gh, git, the web) and changes nothing.
                tools: ["Read", "Glob", "Grep", "Bash", "WebFetch", "WebSearch"],
                sandbox: { enabled: true, autoAllowBashIfSandboxed: false, network: { allowedDomains: NETWORK } },
                canUseTool: async (name: string, input: Record<string, unknown>) => {
                  if (name === "Bash" && isWriteCommand(String(input.command ?? "")))
                    return { behavior: "deny" as const, message: "You only read. Report what should change; a builder makes changes." };
                  if (name.startsWith("mcp__c_") && !(spec.connectors ?? []).some((c) => c.allowed.some((t) => name === `mcp__${c.key}__${t}`)))
                    return { behavior: "deny" as const, message: "That connector tool isn't allowed for you." };
                  return { behavior: "allow" as const, updatedInput: input };
                },
              }
            : {
              tools: builder
                ? ["Read", "Edit", "Write", "Glob", "Grep", "Bash", "TodoWrite"]
                : ["Read", "Glob", "Grep", "Bash"],
              // DEL-5: the builder edits only inside its worktree; commands run in the SDK's sandbox.
              sandbox: { enabled: true, autoAllowBashIfSandboxed: true, network: { allowedDomains: NETWORK } },
              canUseTool: async (name: string, input: Record<string, unknown>) => {
                if (["Edit", "Write"].includes(name) && !(builder && inside(spec.cwd, input.file_path)))
                  return { behavior: "deny" as const, message: "Only files inside your worktree may be changed." };
                return { behavior: "allow" as const, updatedInput: input };
              },
            }),
        ...(() => {
          // DEL-24: our own tools, plus only the connector tools allowed for this role.
          const servers: Record<string, unknown> = server ? { bs: server } : {};
          const disallowed: string[] = [];
          for (const c of spec.connectors ?? []) {
            servers[c.key] = { type: "claudeai-proxy", url: c.url, id: c.id };
            for (const t of c.all) if (!c.allowed.includes(t)) disallowed.push(`mcp__${c.key}__${t}`);
          }
          return Object.keys(servers).length
            ? { mcpServers: servers as Record<string, never>, ...(disallowed.length ? { disallowedTools: disallowed } : {}) }
            : {};
        })(),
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
          if (b.type === "tool_use") tools.push({ id: b.id, name: b.name.replace(/^mcp__bs__/, ""), input: brief(b.input) });
        }
        if (text || tools.length) onMessage(text, tools);
        res.session = m.session_id;
      } else if (m.type === "user" && !m.parent_tool_use_id && onToolResult) {
        const content = m.message.content;
        if (Array.isArray(content))
          for (const b of content)
            if (b.type === "tool_result") onToolResult(b.tool_use_id, clip(resultText(b.content)));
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
 * round 1 and passes from round 2 (unless `verdicts` says otherwise); the delegator acts on plain words.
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

  async shortTitle(title: string): Promise<string> {
    return fallbackShort(title);
  }

  async run(spec: RunSpec, onMessage: OnMessage, onToolResult?: OnToolResult): Promise<RunResult> {
    this.calls.push(spec);
    const n = this.calls.length;
    const call = (name: string, input: unknown, output: string, text = "") => {
      const id = `fake-${n}-${name}-${Math.random().toString(36).slice(2, 7)}`;
      onMessage(text, [{ id, name, input: JSON.stringify(input) }]);
      onToolResult?.(id, output);
    };
    if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs));
    const session = spec.resume ?? `fake-${spec.role}-${this.calls.length}`;
    const f = spec.fake ?? { stage: "spec", round: 1, intent: "x" };
    if (spec.role === "builder") {
      const file =
        f.stage === "spec" ? `specs/${f.intent}.md` : f.stage === "plan" ? `plans/${f.intent}.md` : `src/${f.intent}.txt`;
      const p = join(spec.cwd, file);
      mkdirSync(dirname(p), { recursive: true });
      const content = `# ${f.stage} for ${f.intent}\n\nRound ${f.round}.\n`;
      if (f.round === 1) {
        call("Glob", { pattern: "**/*.md" }, "README.md\nspecs/README.md", "Let me look at how this repo is laid out first.");
        call("Read", { file_path: "README.md" }, "# app\n");
      } else call("Read", { file_path: file }, readFileSafe(p), "I'll fix what the verifier found.");
      writeFileSync(p, content);
      call("Write", { file_path: file, content }, `File written: ${file}`);
      call("Bash", { command: "npm test" }, "Tests  4 passed (4)");
      onMessage(`I wrote ${file}${f.round > 1 ? ", with the verifier's findings fixed" : ""}. The checks pass.`, []);
      return { session, text: `Wrote ${file}.`, structured: undefined, cost: 0 };
    }
    if (spec.role === "investigator") {
      const ask = spec.tools?.find((x) => x.name === "request_connector");
      if (/notion/i.test(spec.prompt) && ask && !spec.connectors?.length && !/allowed Notion/i.test(spec.prompt)) {
        const said = await ask.handler({ connector: "Notion", tools: "notion-search, notion-fetch", why: "The intent links a Notion page." });
        onMessage(`I need Notion to answer this. ${said}`, []);
        return { session, text: `Waiting for the owner to allow Notion.`, structured: undefined, cost: 0 };
      }
      call("Bash", { command: "gh pr view 16 --json statusCheckRollup" }, '{"statusCheckRollup":[]}', "Let me look.");
      const answer = `Looked into it: ${spec.prompt.split("\n")[0]}. Nothing is broken.`;
      onMessage(answer, []);
      return { session, text: answer, structured: undefined, cost: 0 };
    }
    if (spec.role === "verifier") {
      const verdict = this.verdicts(f.stage, f.round);
      const out = {
        verdict,
        findings: verdict === "pass" ? "" : "The acceptance criteria are not testable yet.",
        report: `Round ${f.round}: ${verdict === "pass" ? "matches the intent" : "needs changes"}.`,
      };
      const file = f.stage === "spec" ? `specs/${f.intent}.md` : f.stage === "plan" ? `plans/${f.intent}.md` : `src/${f.intent}.txt`;
      call("Bash", { command: "git diff origin/main...HEAD --stat" }, ` ${file} | 3 +++\n 1 file changed, 3 insertions(+)`, `Round ${f.round}: reading the change.`);
      call("Read", { file_path: file }, `# ${f.stage} for ${f.intent}\n\nRound ${f.round}.`);
      onMessage(verdict === "pass" ? `It matches the intent. ${out.report}` : `Not yet: ${out.findings}`, []);
      return { session, text: JSON.stringify(out), structured: out, cost: 0 };
    }
    // The delegator: "start", "approve", "change …" or anything else for the status.
    const say = spec.prompt.split("\n")[0] ?? "";
    const t = (n: string) => spec.tools?.find((x) => x.name === n);
    let text: string;
    const del = /^delegate (\S+?):?\s+(.+)$/i.exec(say);
    const mt = /^merge task (\d+)/i.exec(say);
    if (/^(investigate|look|why|what|check)\b/i.test(say) && t("investigate")) text = await t("investigate")!.handler({ question: say });
    else if (del && t("delegate")) text = await t("delegate")!.handler({ repo: del[1]!, task: del[2]! });
    else if (mt && t("merge_task")) text = await t("merge_task")!.handler({ task: mt[1]! });
    else if (/^fix\b/i.test(say) && t("fix_ci")) text = await t("fix_ci")!.handler({ pr: say.split(/\s+/)[1] ?? "", problem: say });
    else if (/^(start|take over|go ahead|begin)\b/i.test(say) && t("start")) text = await t("start")!.handler({});
    else if (/^(approve|yes|ok|go)\b/i.test(say) && t("approve_gate")) text = await t("approve_gate")!.handler({});
    else if (/^change\b/i.test(say) && t("request_changes"))
      text = await t("request_changes")!.handler({ feedback: say.replace(/^change\s*/i, "") });
    else text = (await t("get_status")?.handler({})) ?? "Nothing to report.";
    onMessage(text, []);
    return { session, text, structured: undefined, cost: 0 };
  }
}

function readFileSafe(p: string): string {
  try {
    return readFileSync(p, "utf8");
  } catch {
    return "";
  }
}
