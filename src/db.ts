// DEL-12: all state in one SQLite file, so a restart carries on.

import { EventEmitter } from "node:events";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Agent, AgentStatus, ChatTool, ConnectorRequest, Delegator, Message, MessageRef, Permit, Role, Stage } from "./types.ts";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS delegators (
  id TEXT PRIMARY KEY, intent_path TEXT UNIQUE, repo TEXT, title TEXT, short TEXT, kind TEXT,
  autonomy INTEGER, stage TEXT, status TEXT, gate TEXT, next TEXT, session TEXT, prs TEXT,
  feedback TEXT, watch_until INTEGER, watch_next INTEGER, note TEXT, held INTEGER DEFAULT 0, tasks TEXT DEFAULT '[]', created INTEGER, updated INTEGER);
CREATE TABLE IF NOT EXISTS agents (
  id TEXT PRIMARY KEY, delegator TEXT, role TEXT, stage TEXT, round INTEGER, status TEXT,
  session TEXT, created INTEGER);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT, agent TEXT, role TEXT, text TEXT, tools TEXT, chapter TEXT, ref TEXT, at INTEGER);
CREATE TABLE IF NOT EXISTS permits (role TEXT, connector TEXT, tool TEXT, at INTEGER, PRIMARY KEY (role, connector, tool));
CREATE TABLE IF NOT EXISTS requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT, delegator TEXT, agent TEXT, role TEXT, connector TEXT, tools TEXT, why TEXT,
  writes TEXT, status TEXT, told INTEGER DEFAULT 0, at INTEGER);
CREATE TABLE IF NOT EXISTS seen (path TEXT PRIMARY KEY, at INTEGER);
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
`;

type Row = Record<string, unknown>;

export class Db {
  readonly sql: DatabaseSync;
  /** Fires with a delegator id whenever something about it changed (CHAT-6). */
  readonly bus = new EventEmitter();
  constructor(file: string) {
    if (file !== ":memory:") mkdirSync(dirname(file), { recursive: true });
    this.sql = new DatabaseSync(file);
    // DEL-22: the babysitter became the delegator; carry an older database over.
    const old = this.sql.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'babysitters'").get();
    if (old) {
      this.sql.exec("ALTER TABLE babysitters RENAME TO delegators");
      this.sql.exec("ALTER TABLE agents RENAME COLUMN babysitter TO delegator");
      this.sql.exec("UPDATE agents SET role = 'delegator' WHERE role = 'babysitter'");
    }
    this.sql.exec(SCHEMA);
    // Columns added after the first release.
    const has = (t: string, c: string) =>
      (this.sql.prepare(`PRAGMA table_info(${t})`).all() as Row[]).some((r) => r.name === c);
    if (!has("delegators", "held")) this.sql.exec("ALTER TABLE delegators ADD COLUMN held INTEGER DEFAULT 0");
    if (!has("delegators", "tasks")) this.sql.exec("ALTER TABLE delegators ADD COLUMN tasks TEXT DEFAULT '[]'");
    if (!has("messages", "chapter")) this.sql.exec("ALTER TABLE messages ADD COLUMN chapter TEXT");
    if (!has("messages", "ref")) this.sql.exec("ALTER TABLE messages ADD COLUMN ref TEXT");
  }

  private changed(id: string) {
    this.bus.emit("changed", id);
  }

  meta(key: string): string | null {
    const r = this.sql.prepare("SELECT value FROM meta WHERE key = ?").get(key) as Row | undefined;
    return r ? String(r.value) : null;
  }
  setMeta(key: string, value: string) {
    this.sql.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)").run(key, value);
  }

  seen(path: string): boolean {
    return Boolean(this.sql.prepare("SELECT 1 FROM seen WHERE path = ?").get(path));
  }
  markSeen(path: string, at: number) {
    this.sql.prepare("INSERT OR IGNORE INTO seen (path, at) VALUES (?, ?)").run(path, at);
  }

  private toDelegator(r: Row): Delegator {
    return { ...(r as unknown as Delegator), prs: JSON.parse(String(r.prs ?? "{}")), tasks: JSON.parse(String(r.tasks ?? "[]")) };
  }
  delegators(): Delegator[] {
    return (this.sql.prepare("SELECT * FROM delegators ORDER BY created").all() as Row[]).map((r) =>
      this.toDelegator(r),
    );
  }
  delegator(id: string): Delegator | null {
    const r = this.sql.prepare("SELECT * FROM delegators WHERE id = ?").get(id) as Row | undefined;
    return r ? this.toDelegator(r) : null;
  }
  insertDelegator(b: Delegator) {
    this.sql
      .prepare(
        `INSERT INTO delegators (id, intent_path, repo, title, short, kind, autonomy, stage, status, gate, next,
         session, prs, feedback, watch_until, watch_next, note, held, tasks, created, updated)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        b.id, b.intent_path, b.repo, b.title, b.short, b.kind, b.autonomy, b.stage, b.status, b.gate, b.next,
        b.session, JSON.stringify(b.prs), b.feedback, b.watch_until, b.watch_next, b.note, b.held, JSON.stringify(b.tasks ?? []), b.created, b.updated,
      );
    this.insertAgent({ id: b.id, delegator: b.id, role: "delegator", stage: null, round: 0, status: "idle", session: null, created: b.created });
    this.changed(b.id);
  }
  updateDelegator(id: string, patch: Partial<Delegator>, now = Date.now()) {
    const cols = Object.keys(patch).filter((k) => k !== "id");
    if (!cols.length) return;
    const vals = cols.map((k) => {
      const v = (patch as Row)[k];
      return k === "prs" || k === "tasks" ? JSON.stringify(v) : (v as string | number | null);
    });
    this.sql
      .prepare(`UPDATE delegators SET ${cols.map((c) => `${c} = ?`).join(", ")}, updated = ? WHERE id = ?`)
      .run(...vals, now, id);
    this.changed(id);
  }

  agents(delegator?: string): Agent[] {
    return (
      delegator
        ? this.sql.prepare("SELECT * FROM agents WHERE delegator = ? ORDER BY created, rowid").all(delegator)
        : this.sql.prepare("SELECT * FROM agents ORDER BY created, rowid").all()
    ) as unknown as Agent[];
  }
  agent(id: string): Agent | null {
    return (this.sql.prepare("SELECT * FROM agents WHERE id = ?").get(id) as unknown as Agent) ?? null;
  }
  insertAgent(a: Agent) {
    this.sql
      .prepare("INSERT INTO agents (id, delegator, role, stage, round, status, session, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(a.id, a.delegator, a.role, a.stage, a.round, a.status, a.session, a.created);
    this.changed(a.delegator);
  }
  updateAgent(id: string, patch: { status?: AgentStatus; session?: string | null; round?: number }) {
    const a = this.agent(id);
    if (!a) return;
    const n = { ...a, ...patch };
    this.sql.prepare("UPDATE agents SET status = ?, session = ?, round = ? WHERE id = ?").run(n.status, n.session, n.round, id);
    this.changed(a.delegator);
  }
  /** The builder or verifier of a delegator's stage, if one was started. */
  agentFor(delegator: string, role: Role, stage: Stage | string): Agent | null {
    return (
      (this.sql
        .prepare("SELECT * FROM agents WHERE delegator = ? AND role = ? AND stage = ? ORDER BY created DESC, rowid DESC LIMIT 1")
        .get(delegator, role, stage) as unknown as Agent) ?? null
    );
  }

  // ---- DEL-24, DEL-25: connector requests and permits ----

  private toRequest(r: Row): ConnectorRequest {
    return { ...(r as unknown as ConnectorRequest), tools: JSON.parse(String(r.tools)), writes: JSON.parse(String(r.writes ?? "[]")) };
  }
  addRequest(q: Omit<ConnectorRequest, "id" | "status" | "told">): ConnectorRequest {
    const r = this.sql
      .prepare("INSERT INTO requests (delegator, agent, role, connector, tools, why, writes, status, told, at) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', 0, ?)")
      .run(q.delegator, q.agent, q.role, q.connector, JSON.stringify(q.tools), q.why, JSON.stringify(q.writes), q.at);
    this.changed(q.delegator);
    return this.request(Number(r.lastInsertRowid))!;
  }
  request(id: number): ConnectorRequest | null {
    const r = this.sql.prepare("SELECT * FROM requests WHERE id = ?").get(id) as Row | undefined;
    return r ? this.toRequest(r) : null;
  }
  requests(delegator?: string): ConnectorRequest[] {
    const rows = (delegator
      ? this.sql.prepare("SELECT * FROM requests WHERE delegator = ? ORDER BY id").all(delegator)
      : this.sql.prepare("SELECT * FROM requests ORDER BY id").all()) as Row[];
    return rows.map((r) => this.toRequest(r));
  }
  updateRequest(id: number, patch: { status?: ConnectorRequest["status"]; told?: number }) {
    const q = this.request(id);
    if (!q) return;
    const n = { ...q, ...patch };
    this.sql.prepare("UPDATE requests SET status = ?, told = ? WHERE id = ?").run(n.status, n.told, id);
    this.changed(q.delegator);
  }
  permits(role?: Role): Permit[] {
    return (role
      ? this.sql.prepare("SELECT * FROM permits WHERE role = ? ORDER BY connector, tool").all(role)
      : this.sql.prepare("SELECT * FROM permits ORDER BY role, connector, tool").all()) as unknown as Permit[];
  }
  addPermit(p: Permit) {
    this.sql.prepare("INSERT OR IGNORE INTO permits (role, connector, tool, at) VALUES (?, ?, ?, ?)").run(p.role, p.connector, p.tool, p.at);
    this.bus.emit("changed", "");
  }
  removePermit(role: string, connector: string, tool: string) {
    this.sql.prepare("DELETE FROM permits WHERE role = ? AND connector = ? AND tool = ?").run(role, connector, tool);
    this.bus.emit("changed", "");
  }

  messages(agent: string): Message[] {
    return (this.sql.prepare("SELECT * FROM messages WHERE agent = ? ORDER BY id").all(agent) as Row[]).map((r) => ({
      ...(r as unknown as Message),
      tools: JSON.parse(String(r.tools ?? "[]")) as ChatTool[],
      chapter: (r.chapter as string | null) ?? null,
      ref: r.ref ? (JSON.parse(String(r.ref)) as MessageRef) : null,
    }));
  }
  addMessage(
    agent: string,
    role: "user" | "assistant",
    text: string,
    tools: ChatTool[] = [],
    at = Date.now(),
    extra: { chapter?: string | null; ref?: MessageRef | null } = {},
  ) {
    this.sql
      .prepare("INSERT INTO messages (agent, role, text, tools, chapter, ref, at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(agent, role, text, JSON.stringify(tools), extra.chapter ?? null, extra.ref ? JSON.stringify(extra.ref) : null, at);
    const a = this.agent(agent);
    if (a) this.changed(a.delegator);
  }
  /** CHAT-10: a tool's answer, put on the message that called it. */
  setToolOutput(agent: string, toolId: string, output: string) {
    const rows = this.sql
      .prepare("SELECT id, tools FROM messages WHERE agent = ? AND tools LIKE ? ORDER BY id DESC LIMIT 5")
      .all(agent, `%${toolId}%`) as Row[];
    for (const r of rows) {
      const tools = JSON.parse(String(r.tools)) as ChatTool[];
      const t = tools.find((x) => x.id === toolId);
      if (!t) continue;
      t.output = output;
      this.sql.prepare("UPDATE messages SET tools = ? WHERE id = ?").run(JSON.stringify(tools), r.id as number);
      const a = this.agent(agent);
      if (a) this.changed(a.delegator);
      return;
    }
  }
}
