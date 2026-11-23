// DEL-1, DEL-2: intents are read from the main branch of the intents repo, never written.

import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Config } from "./config.ts";
import { run } from "./exec.ts";
import { earlierTitle, type ImportedState, isEarlierFormat, mapAutonomy, mapState } from "./mapper.ts";

export interface Intent {
  path: string;
  title: string;
  repo: string;
  autonomy: number;
  kind: string;
  short: string;
  body: string;
  /** DEL-15: set for an intent in the earlier Towercab's format: where it already stands. */
  imported?: ImportedState;
}

/** Reads `key: value` front matter; anything without front matter is not an intent. */
export function parseIntent(path: string, text: string): Intent | null {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!m) return null;
  const fm: Record<string, string> = {};
  for (const line of m[1]!.split(/\r?\n/)) {
    const kv = /^([A-Za-z_]+):\s*(.*)$/.exec(line);
    if (kv) fm[kv[1]!.toLowerCase()] = kv[2]!.trim().replace(/^["']|["']$/g, "");
  }
  const body = m[2]!.trim();
  if (isEarlierFormat(path, fm))
    return {
      path,
      title: fm.title || earlierTitle(body) || path.replace(/\/intent\.md$/, "").replace(/^.*\//, ""),
      repo: fm.repo ?? "",
      autonomy: mapAutonomy(fm.autonomy ?? fm.a),
      kind: fm.kind || "feature",
      short: fm.short || "",
      body,
      imported: mapState(fm),
    };
  const heading = /^#\s+(.+)$/m.exec(body)?.[1];
  const title = fm.title || heading || path.replace(/^.*\//, "").replace(/\.md$/, "");
  const a = Number(String(fm.autonomy ?? "1").replace(/^a/i, ""));
  return {
    path,
    title,
    repo: fm.repo ?? "",
    autonomy: Number.isFinite(a) ? Math.min(4, Math.max(1, Math.round(a))) : 1,
    kind: fm.kind || "feature",
    short: fm.short || "",
    body,
  };
}

export class IntentSource {
  readonly dir: string;
  private ref: string;
  private cfg: Config;
  constructor(cfg: Config) {
    this.cfg = cfg;
    this.dir = cfg.intents.path ?? join(cfg.dataDir, "intents-repo");
    this.ref = cfg.intents.path ? cfg.intents.branch : `origin/${cfg.intents.branch}`;
  }

  /** Brings the intents repo up to date and lists the intent files on main. */
  async sync(): Promise<string[]> {
    const gh = this.cfg.intents.github;
    if (gh) {
      if (!existsSync(join(this.dir, ".git")))
        await run("gh", ["repo", "clone", gh, this.dir, "--", "--quiet"]);
      else await run("git", ["-C", this.dir, "fetch", "--quiet", "origin", this.cfg.intents.branch]);
    }
    const out = await run("git", ["-C", this.dir, "ls-tree", "-r", "--name-only", this.ref, "--", this.cfg.intents.dir]);
    return out
      .split("\n")
      // DEL-15: in a folder per intent only intent.md is the intent; plan.md and notes beside it are not.
      .filter((p) => p.endsWith(".md") && !/(^|\/)(README|_)[^/]*$/i.test(p))
      .filter((p) => !/\/[^/]+\/[^/]+\.md$/.test(p.slice(this.cfg.intents.dir.length)) || p.endsWith("/intent.md"));
  }

  async read(path: string): Promise<Intent | null> {
    const text = await run("git", ["-C", this.dir, "show", `${this.ref}:${path}`]);
    return parseIntent(path, text);
  }
}
