// A hermetic world: a bare intents repo, a bare target repo, fake agents, a clock.

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeRunner } from "../src/agents.ts";
import { FakeCatalog } from "../src/connectors.ts";
import { type Config, loadConfig, type RepoConfig } from "../src/config.ts";
import { Db } from "../src/db.ts";
import { Forge } from "../src/forge.ts";
import { IntentSource } from "../src/intents.ts";
import { Factory } from "../src/pipeline.ts";

const git = (cwd: string, ...a: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

export function tmp(prefix = "bs-") {
  return mkdtempSync(join(tmpdir(), prefix));
}

/** A bare repo with one commit on main, and a working clone to push from. */
export function bareRepo(files: Record<string, string> = { "README.md": "# repo\n" }) {
  const root = tmp();
  const bare = join(root, "bare.git");
  git(root, "init", "-q", "--bare", "-b", "main", bare);
  const work = join(root, "work");
  git(root, "clone", "-q", bare, work);
  git(work, "checkout", "-q", "-b", "main");
  for (const [p, c] of Object.entries(files)) {
    mkdirSync(join(work, p, ".."), { recursive: true });
    writeFileSync(join(work, p), c);
  }
  git(work, "add", "-A");
  git(work, "commit", "-q", "-m", "init");
  git(work, "push", "-q", "origin", "main");
  return {
    bare,
    work,
    /** The owner merges an intent: it lands on main (gate 0). */
    merge(path: string, text: string) {
      mkdirSync(join(work, path, ".."), { recursive: true });
      writeFileSync(join(work, path), text);
      git(work, "add", "-A");
      git(work, "commit", "-q", "-m", `add ${path}`);
      git(work, "push", "-q", "origin", "main");
    },
    files(): string[] {
      return git(work, "ls-tree", "-r", "--name-only", "origin/main").split("\n").filter(Boolean);
    },
    fetch() {
      git(work, "fetch", "-q", "origin");
    },
  };
}

export const intentText = (o: { repo?: string; autonomy?: string; title?: string; short?: string } = {}) =>
  `---\ntitle: ${o.title ?? "Show the weather on the home page"}\nrepo: ${o.repo ?? "app"}\nautonomy: ${o.autonomy ?? "a4"}\n${o.short ? `short: ${o.short}\n` : ""}---\n\nPeople want today's weather on the home page.\n`;

export function world(o: { repo?: Partial<RepoConfig>; runner?: FakeRunner; startExisting?: boolean } = {}) {
  const intents = bareRepo({ "intents/README.md": "# intents\n" });
  const app = bareRepo();
  const dataDir = tmp("bs-data-");
  const cfgFile = join(dataDir, "cfg.json");
  writeFileSync(
    cfgFile,
    JSON.stringify({
      dataDir,
      intents: { github: undefined, path: intents.work },
      pollSeconds: 0,
      startExisting: o.startExisting ?? false,
      repos: [{ name: "app", path: app.bare, ...o.repo }],
    }),
  );
  const cfg: Config = loadConfig(cfgFile, { fake: true });
  // The intents checkout is a local clone; read its origin/main through the github code path's ref.
  cfg.intents = { ...cfg.intents, path: intents.work, branch: "origin/main" };
  const db = new Db(":memory:");
  const runner = o.runner ?? new FakeRunner();
  let clock = 1_000_000;
  const now = () => clock;
  const catalog = new FakeCatalog();
  const factory = new Factory({ db, cfg, forge: new Forge(dataDir), runner, intents: new IntentSource(cfg), now, catalog });
  return {
    intents,
    app,
    db,
    cfg,
    runner,
    factory,
    catalog,
    advance(ms: number) {
      clock += ms;
    },
    async pass(n = 1) {
      for (let i = 0; i < n; i++) {
        intents.fetch();
        await factory.tick();
        await factory.settle();
      }
    },
  };
}
