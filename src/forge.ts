// DEL-6, DEL-13: clones, worktrees, pull requests and merges, on GitHub or in a local repo.

import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { RepoConfig } from "./config.ts";
import { Locks, run } from "./exec.ts";

export interface PullRequest {
  num: number;
  url: string;
}

export class Forge {
  private locks = new Locks();
  private dataDir: string;
  constructor(dataDir: string) {
    this.dataDir = dataDir;
  }

  base(r: RepoConfig) {
    return r.base ?? "main";
  }

  /** Our own clone of the repo, fetched. */
  clone(r: RepoConfig): Promise<string> {
    const dir = join(this.dataDir, "repos", r.name);
    return this.locks.with(r.name, async () => {
      if (!existsSync(join(dir, ".git"))) {
        mkdirSync(join(this.dataDir, "repos"), { recursive: true });
        if (r.github) await run("gh", ["repo", "clone", r.github, dir, "--", "--quiet"]);
        else await run("git", ["clone", "--quiet", r.path!, dir]);
        await run("git", ["-C", dir, "config", "user.name", "babysitter"]);
        await run("git", ["-C", dir, "config", "user.email", "babysitter@localhost"]);
      }
      await run("git", ["-C", dir, "fetch", "--quiet", "--prune", "origin"]);
      return dir;
    });
  }

  /**
   * A worktree on `branch`. A branch already pushed carries on from there (a new round or the owner's
   * changes); otherwise it starts from the base.
   */
  async worktree(r: RepoConfig, branch: string): Promise<string> {
    const dir = await this.clone(r);
    const wt = join(this.dataDir, "work", branch.replace(/[^\w.-]/g, "_"));
    return this.locks.with(r.name, async () => {
      if (existsSync(wt)) return wt;
      const remote = await run("git", ["-C", dir, "ls-remote", "--heads", "origin", branch]);
      const from = remote.trim() ? `origin/${branch}` : `origin/${this.base(r)}`;
      await run("git", ["-C", dir, "worktree", "add", "--quiet", "-B", branch, wt, from]);
      return wt;
    });
  }

  async dropWorktree(r: RepoConfig, branch: string) {
    const dir = await this.clone(r);
    const wt = join(this.dataDir, "work", branch.replace(/[^\w.-]/g, "_"));
    await this.locks.with(r.name, async () => {
      if (existsSync(wt)) await run("git", ["-C", dir, "worktree", "remove", "--force", wt]).catch(() => rmSync(wt, { recursive: true, force: true }));
      await run("git", ["-C", dir, "worktree", "prune"]);
    });
  }

  /** Commits what the builder left. Returns whether the branch differs from the base at all. */
  async commit(r: RepoConfig, wt: string, message: string): Promise<boolean> {
    await run("git", ["-C", wt, "add", "-A"]);
    const staged = await run("git", ["-C", wt, "status", "--porcelain"]);
    if (staged.trim()) await run("git", ["-C", wt, "commit", "--quiet", "-m", message]);
    const ahead = await run("git", ["-C", wt, "rev-list", "--count", `origin/${this.base(r)}..HEAD`]);
    return Number(ahead.trim()) > 0;
  }

  /** Pushes the branch and opens its pull request, or updates the one already open. */
  async publish(r: RepoConfig, wt: string, branch: string, title: string, body: string, open: PullRequest | null): Promise<PullRequest> {
    await run("git", ["-C", wt, "push", "--quiet", "--force", "origin", `HEAD:refs/heads/${branch}`]);
    if (open) return open;
    if (!r.github) {
      const n = Number(await run("git", ["-C", wt, "rev-list", "--count", "HEAD"]));
      return { num: n, url: `${r.path}#${branch}` };
    }
    const url = (
      await run("gh", ["pr", "create", "--repo", r.github, "--base", this.base(r), "--head", branch, "--title", title, "--body", body], wt)
    ).trim();
    return { num: Number(/\/pull\/(\d+)/.exec(url)?.[1] ?? 0), url };
  }

  /** DEL-6: the verifier's one report on the pull request. */
  async comment(r: RepoConfig, pr: PullRequest, text: string) {
    if (r.github) await run("gh", ["pr", "comment", String(pr.num), "--repo", r.github, "--body", text]);
  }

  /** Squash-merges the pull request into the base. */
  async merge(r: RepoConfig, pr: PullRequest, branch: string, title: string) {
    if (r.github) {
      await run("gh", ["pr", "merge", String(pr.num), "--repo", r.github, "--squash", "--delete-branch"]);
    } else {
      const dir = await this.clone(r);
      await this.locks.with(r.name, async () => {
        const base = this.base(r);
        await run("git", ["-C", dir, "checkout", "--quiet", "-B", base, `origin/${base}`]);
        await run("git", ["-C", dir, "merge", "--quiet", "--squash", `origin/${branch}`]);
        await run("git", ["-C", dir, "commit", "--quiet", "-m", title]);
        await run("git", ["-C", dir, "push", "--quiet", "origin", base]);
        await run("git", ["-C", dir, "push", "--quiet", "origin", "--delete", branch]).catch(() => {});
      });
    }
    await this.dropWorktree(r, branch);
    await this.clone(r);
  }
}
