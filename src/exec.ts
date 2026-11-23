// Running git, gh and the repos' own deploy/watch/rollback commands.

import { execFile } from "node:child_process";

export interface ExecResult {
  ok: boolean;
  out: string;
  err: string;
}

/** Runs a program; fails with its stderr as the reason. */
export function run(cmd: string, args: string[], cwd?: string, timeoutMs = 10 * 60_000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { cwd, timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024 }, (e, out, err) => {
      if (e) reject(new Error(`${cmd} ${args.slice(0, 3).join(" ")} failed: ${String(err || e.message).trim()}`));
      else resolve(String(out));
    });
  });
}

/** Runs a shell command from the config and reports whether it exited 0. */
export function sh(command: string, cwd: string, timeoutMs = 15 * 60_000): Promise<ExecResult> {
  return new Promise((resolve) => {
    execFile("bash", ["-lc", command], { cwd, timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024 }, (e, out, err) =>
      resolve({ ok: !e, out: String(out), err: String(err) }),
    );
  });
}

/** One at a time per key: git in one clone must not run twice at once. */
export class Locks {
  private tails = new Map<string, Promise<unknown>>();
  with<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.tails.get(key) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    this.tails.set(key, next.catch(() => {}));
    return next;
  }
}
