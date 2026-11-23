// DEL-1, DEL-9, DEL-13: the config file.

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

export interface RepoConfig {
  /** The name intents use in `repo:`. */
  name: string;
  /** `owner/name` on GitHub: pull requests through `gh`. */
  github?: string;
  /** A local git repo (bare is best): a pull request is a branch, a merge is a squash onto the base. */
  path?: string;
  base?: string;
  deploy?: string;
  watch?: string;
  rollback?: string;
  watchMinutes?: number;
  watchEverySeconds?: number;
}

export interface Config {
  dataDir: string;
  port: number;
  intents: { path?: string; github?: string; dir: string; branch: string };
  pollSeconds: number;
  startExisting: boolean;
  repos: RepoConfig[];
  model: string;
  titleModel: string;
  maxRounds: number;
  /** DEL-16: every new babysitter waits for the owner to say start. */
  hold: boolean;
  fake: boolean;
}

export function loadConfig(file: string | null, over: Partial<Config> = {}): Config {
  const raw = file ? (JSON.parse(readFileSync(file, "utf8")) as Partial<Config>) : {};
  const base = file ? resolve(file, "..") : process.cwd();
  const cfg: Config = {
    dataDir: resolve(base, raw.dataDir ?? join(homedir(), ".local/share/towercab-next")),
    port: raw.port ?? 4317,
    intents: {
      dir: "intents",
      branch: "main",
      ...raw.intents,
      ...(raw.intents?.path ? { path: resolve(base, raw.intents.path) } : {}),
    },
    pollSeconds: raw.pollSeconds ?? 30,
    startExisting: raw.startExisting ?? false,
    repos: (raw.repos ?? []).map((r) => (r.path ? { ...r, path: resolve(base, r.path) } : r)),
    model: raw.model ?? "claude-opus-5-5",
    titleModel: raw.titleModel ?? "claude-haiku-5-5",
    maxRounds: raw.maxRounds ?? 3,
    hold: raw.hold ?? false,
    fake: raw.fake ?? false,
    ...over,
  };
  if (!cfg.intents.path && !cfg.intents.github)
    throw new Error("The config names no intents repo: set intents.path or intents.github.");
  for (const r of cfg.repos)
    if (!r.github && !r.path) throw new Error(`Repo ${r.name} needs either github or path.`);
  return cfg;
}
