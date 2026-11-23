import { expect, test } from "vitest";
import { GitHubReader, summarizePr } from "../src/github.ts";
import { intentText, world } from "./world.ts";

// Shaped like schedai#16: every check done and green, but the ruleset requires `ci-ok`, which no job reports.
const stuck = {
  title: "Spec: planning engine on its own server",
  state: "OPEN",
  mergeable: "MERGEABLE",
  mergeStateStatus: "BLOCKED",
  headRefName: "towercab/x-spec",
  baseRefName: "main",
  statusCheckRollup: [
    { __typename: "CheckRun", name: "Lint, types, tests & specs", status: "COMPLETED", conclusion: "SUCCESS" },
    { __typename: "CheckRun", name: "End-to-end", status: "COMPLETED", conclusion: "FAILURE", detailsUrl: "https://github.com/o/r/actions/runs/1/job/2" },
    { __typename: "StatusContext", context: "Vercel", state: "SUCCESS" },
  ],
};

test("github: a required check that never reports is named, with where the fix belongs", () => {
  const s = summarizePr(stuck, ["ci-ok"]);
  expect(s).toMatch(/merge state blocked/);
  expect(s).toMatch(/- End-to-end: failure \(log: https:\/\/github\.com\/o\/r\/actions\/runs\/1\/job\/2\)/);
  expect(s).toMatch(/Never reported: ci-ok/);
  expect(s).toMatch(/on the base branch, not in this pull request/);
  expect(summarizePr(stuck, ["Lint, types, tests & specs"])).not.toMatch(/Never reported/);
});

test("github: the reader asks gh for the pull request and the branch rules", async () => {
  const calls: string[][] = [];
  const gh = new GitHubReader(async (_c, a) => {
    calls.push(a);
    if (a[0] === "pr") return JSON.stringify(stuck);
    if (a[1]?.includes("/rules/branches/")) return JSON.stringify([{ type: "required_status_checks", parameters: { required_status_checks: [{ context: "ci-ok" }] } }]);
    throw new Error("404");
  });
  const s = await gh.pr("https://github.com/o/schedai/pull/16");
  expect(calls[0]).toEqual(["pr", "view", "16", "--repo", "o/schedai", "--json", expect.stringContaining("statusCheckRollup")]);
  expect(calls[1]).toEqual(["api", "repos/o/schedai/rules/branches/main"]);
  expect(s).toMatch(/Never reported: ci-ok/);
  expect(await gh.pr("/pr/app/1")).toMatch(/not a GitHub pull request/);
});

test("github: the babysitter reads its pull requests and can send a builder to fix CI", async () => {
  const w = world();
  await w.pass();
  w.intents.merge("intents/weather.md", intentText({ autonomy: "a1" }));
  await w.pass();
  expect(await w.factory.readPr("weather", "spec")).toMatch(/local repo\): open/);
  const before = w.runner.calls.length;
  expect(w.factory.fixCi("weather", "spec", "the tests fail")).toMatch(/A builder is on it/);
  await w.factory.settle();
  const call = w.runner.calls.slice(before).find((c) => c.role === "builder")!;
  expect(call.prompt).toMatch(/CI of this pull request/);
  expect(call.cwd).toMatch(/tc_weather-spec/);
  expect(w.db.babysitter("weather")).toMatchObject({ status: "owner", gate: "waiting" });
  expect(w.db.messages("weather").at(-1)!.text).toMatch(/Pushed a CI fix/);
});
