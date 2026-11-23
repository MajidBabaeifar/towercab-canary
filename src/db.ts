// DEL-12: all state in one SQLite file, so a restart carries on.

import { EventEmitter } from "node:events";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Agent, AgentStatus, Babysitter, ChatTool, Message, Role, Stage } from "./types.ts";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS babysitters (
  id TEXT PRIMARY KEY, intent_path TEXT UNIQUE, repo TEXT, title TEXT, short TEXT, kind TEXT,
  autonomy INTEGER, stage TEXT, status TEXT, gate TEXT, next TEXT, session TEXT, prs TEXT,
  feedback TEXT, watch_until INTEGER, watch_next INTEGER, note TEXT, created INTEGER, updated INTEGER);
CREATE TABLE IF NOT EXISTS agents (
  id TEXT PRIMARY KEY, babysitter TEXT, role TEXT, stage TEXT, round INTEGER, status TEXT,
  session TEXT, created INTEGER);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT, agent TEXT, role TEXT, text TEXT, tools TEXT, at INTEGER);
CREATE TABLE IF NOT EXISTS seen (path TEXT PRIMARY KEY, at INTEGER);
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
`;

type Row = Record<string, unknown>;

export class Db {
  readonly sql: DatabaseSync;
  /** Fires with a babysitter id whenever something about it changed (CHAT-6). */
  readonly bus = new EventEmitter();
  constructor(file: string) {
    if (file !== ":memory:") mkdirSync(dirname(file), { recursive: true });
    this.sql = new DatabaseSync(file);
    this.sql.exec(SCHEMA);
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

  private toBabysitter(r: Row): Babysitter {
    return { ...(r as unknown as Babysitter), prs: JSON.parse(String(r.prs ?? "{}")) };
  }
  babysitters(): Babysitter[] {
    return (this.sql.prepare("SELECT * FROM babysitters ORDER BY created").all() as Row[]).map((r) =>
      this.toBabysitter(r),
    );
  }
  babysitter(id: string): Babysitter | null {
    const r = this.sql.prepare("SELECT * FROM babysitters WHERE id = ?").get(id) as Row | undefined;
    return r ? this.toBabysitter(r) : null;
  }
  insertBabysitter(b: Babysitter) {
    this.sql
      .prepare(
        `INSERT INTO babysitters (id, intent_path, repo, title, short, kind, autonomy, stage, status, gate, next,
         session, prs, feedback, watch_until, watch_next, note, created, updated)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        b.id, b.intent_path, b.repo, b.title, b.short, b.kind, b.autonomy, b.stage, b.status, b.gate, b.next,
        b.session, JSON.stringify(b.prs), b.feedback, b.watch_until, b.watch_next, b.note, b.created, b.updated,
      );
    this.insertAgent({ id: b.id, babysitter: b.id, role: "babysitter", stage: null, round: 0, status: "idle", session: null, created: b.created });
    this.changed(b.id);
  }
  updateBabysitter(id: string, patch: Partial<Babysitter>, now = Date.now()) {
    const cols = Object.keys(patch).filter((k) => k !== "id");
    if (!cols.length) return;
    const vals = cols.map((k) => {
      const v = (patch as Row)[k];
      return k === "prs" ? JSON.stringify(v) : (v as string | number | null);
    });
    this.sql
      .prepare(`UPDATE babysitters SET ${cols.map((c) => `${c} = ?`).join(", ")}, updated = ? WHERE id = ?`)
      .run(...vals, now, id);
    this.changed(id);
  }

  agents(babysitter?: string): Agent[] {
    return (
      babysitter
        ? this.sql.prepare("SELECT * FROM agents WHERE babysitter = ? ORDER BY created, rowid").all(babysitter)
        : this.sql.prepare("SELECT * FROM agents ORDER BY created, rowid").all()
    ) as unknown as Agent[];
  }
  agent(id: string): Agent | null {
    return (this.sql.prepare("SELECT * FROM agents WHERE id = ?").get(id) as unknown as Agent) ?? null;
  }
  insertAgent(a: Agent) {
    this.sql
      .prepare("INSERT INTO agents (id, babysitter, role, stage, round, status, session, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(a.id, a.babysitter, a.role, a.stage, a.round, a.status, a.session, a.created);
    this.changed(a.babysitter);
  }
  updateAgent(id: string, patch: { status?: AgentStatus; session?: string | null; round?: number }) {
    const a = this.agent(id);
    if (!a) return;
    const n = { ...a, ...patch };
    this.sql.prepare("UPDATE agents SET status = ?, session = ?, round = ? WHERE id = ?").run(n.status, n.session, n.round, id);
    this.changed(a.babysitter);
  }
  /** The builder or verifier of a babysitter's stage, if one was started. */
  agentFor(babysitter: string, role: Role, stage: Stage): Agent | null {
    return (
      (this.sql
        .prepare("SELECT * FROM agents WHERE babysitter = ? AND role = ? AND stage = ? ORDER BY created DESC, rowid DESC LIMIT 1")
        .get(babysitter, role, stage) as unknown as Agent) ?? null
    );
  }

  messages(agent: string): Message[] {
    return (this.sql.prepare("SELECT * FROM messages WHERE agent = ? ORDER BY id").all(agent) as Row[]).map((r) => ({
      ...(r as unknown as Message),
      tools: JSON.parse(String(r.tools ?? "[]")) as ChatTool[],
    }));
  }
  addMessage(agent: string, role: "user" | "assistant", text: string, tools: ChatTool[] = [], at = Date.now()) {
    this.sql.prepare("INSERT INTO messages (agent, role, text, tools, at) VALUES (?, ?, ?, ?, ?)").run(agent, role, text, JSON.stringify(tools), at);
    const a = this.agent(agent);
    if (a) this.changed(a.babysitter);
  }
}
