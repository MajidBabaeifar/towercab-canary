// DEL-24..26: the owner's claude.ai connectors, which an agent gets only tool by tool and only once the owner allows.

import { query } from "@anthropic-ai/claude-agent-sdk";

export interface ConnectorTool {
  name: string;
  /** The connector marks it read-only (`annotations.readOnly`). */
  readOnly: boolean;
}

export interface Connector {
  /** "Notion", as the owner knows it (the claude.ai server name without "claude.ai "). */
  name: string;
  /** Key used in tool names: `mcp__<key>__<tool>`. */
  key: string;
  url: string;
  id: string;
  tools: ConnectorTool[];
}

export interface ConnectorCatalog {
  list(): Promise<Connector[]>;
}

export const keyOf = (name: string) => `c_${name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "")}`;

/** Finds a connector by the name an agent wrote ("notion", "claude.ai Notion", "Google Drive"). */
export function findConnector(list: Connector[], name: string): Connector | undefined {
  const n = name.toLowerCase().replace(/^claude\.ai\s+/, "").trim();
  return list.find((c) => c.name.toLowerCase() === n || c.key === name || c.key === keyOf(n));
}

/**
 * Reads the connectors from one short session: they connect in the background, so it waits until none is pending
 * (at most `waitMs`), then asks `mcpServerStatus()`. Cached for a day.
 */
export class SdkCatalog implements ConnectorCatalog {
  private cache: { at: number; list: Connector[] } | null = null;
  private cwd: string;
  private waitMs: number;
  constructor(cwd: string, waitMs = 20_000) {
    this.cwd = cwd;
    this.waitMs = waitMs;
  }

  async list(): Promise<Connector[]> {
    if (this.cache && Date.now() - this.cache.at < 24 * 3_600_000) return this.cache.list;
    let release!: () => void;
    const hold = new Promise<void>((r) => (release = r));
    async function* prompt() {
      yield { type: "user" as const, message: { role: "user" as const, content: "Say ok." }, parent_tool_use_id: null, session_id: "" };
      await hold;
    }
    const q = query({ prompt: prompt(), options: { cwd: this.cwd, model: "claude-haiku-5-5", tools: [], settingSources: [], maxTurns: 1 } });
    try {
      const it = q[Symbol.asyncIterator]();
      for (;;) {
        const { value, done } = await it.next();
        if (done || value.type === "result") break;
      }
      type Status = { name: string; status: string; config?: { type?: string; url?: string; id?: string }; tools?: { name: string; annotations?: { readOnly?: boolean } }[] };
      let st: Status[] = [];
      for (const end = Date.now() + this.waitMs; Date.now() < end; ) {
        st = (await q.mcpServerStatus()) as Status[];
        if (st.length && !st.some((s) => s.status === "pending")) break;
        await new Promise((r) => setTimeout(r, 1000));
      }
      const list = st
        .filter((s) => s.config?.type === "claudeai-proxy" && s.status === "connected" && s.config.url && s.config.id)
        .map((s) => {
          const name = s.name.replace(/^claude\.ai\s+/, "");
          return {
            name,
            key: keyOf(name),
            url: s.config!.url!,
            id: s.config!.id!,
            tools: (s.tools ?? []).map((t) => ({ name: t.name, readOnly: t.annotations?.readOnly === true })),
          };
        });
      this.cache = { at: Date.now(), list };
      return list;
    } finally {
      release();
      q.interrupt().catch(() => {});
    }
  }
}

/** For tests and the fake mode. */
export class FakeCatalog implements ConnectorCatalog {
  connectors: Connector[];
  constructor(connectors?: Connector[]) {
    this.connectors = connectors ?? [
      {
        name: "Notion",
        key: "c_notion",
        url: "https://mcp.notion.com/mcp",
        id: "mcpsrv_notion",
        tools: [
          { name: "notion-search", readOnly: true },
          { name: "notion-fetch", readOnly: true },
          { name: "notion-update-page", readOnly: false },
        ],
      },
    ];
  }
  async list() {
    return this.connectors;
  }
}
