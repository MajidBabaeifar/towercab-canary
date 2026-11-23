import { expect, test } from "vitest";
import { isWriteCommand } from "../src/agents.ts";
import { intentText, world } from "./world.ts";

test("access: the investigator reads freely but every change is refused", () => {
  for (const c of [
    "gh pr view 16 --repo o/r --json statusCheckRollup",
    "gh api repos/o/r/rules/branches/main",
    "gh run view 1 --log-failed | tail -50",
    "git -C repos/r log --oneline -5 2>&1",
    "cat .github/workflows/ci.yml > /dev/null",
    "grep -rn ci-ok .github",
  ])
    expect(isWriteCommand(c), c).toBe(false);
  for (const c of [
    "gh pr merge 16 --squash",
    "gh pr comment 16 --body hi",
    "gh api -X PUT repos/o/r/rulesets/1 --input r.json",
    "gh api repos/o/r/rulesets/1 -f name=x",
    "gh workflow run ci.yml",
    "git push origin main",
    "rm -rf repos",
    "echo x > file.txt",
  ])
    expect(isWriteCommand(c), c).toBe(true);
});

test("delegate: a builder does side work in its own pull request, merged when the owner says", async () => {
  const w = world();
  await w.pass();
  w.intents.merge("intents/weather.md", intentText({ autonomy: "a1" }));
  await w.pass();
  expect(w.factory.delegate("weather", "nope", "x")).toMatch(/not a repo in the config/);
  expect(w.factory.delegate("weather", "app", "Add a gate job to CI.\nDetails here.")).toMatch(/Task 1 handed to a builder in app/);
  await w.factory.settle();
  const b = w.db.delegator("weather")!;
  expect(b.tasks[0]).toMatchObject({ n: 1, repo: "app", title: "Add a gate job to CI", status: "waiting", branch: "tc/weather-task1" });
  expect(b.tasks[0]!.pr?.url).toMatch(/^\/pr\/app\/\d+$/);
  expect(b).toMatchObject({ status: "owner", gate: "waiting" });
  expect(w.db.agent("weather/task-1/builder")).toMatchObject({ status: "finished" });
  const refs = w.db.messages("weather").flatMap((m) => (m.ref ? [m.ref.label] : []));
  expect(refs).toEqual(expect.arrayContaining(["Builder · Task 1 · round 1", "Verifier · Task 1 · round 2"]));
  expect(w.factory.mergeTask("weather", 1)).toBe("Merging task 1.");
  await w.factory.settle();
  expect(w.db.delegator("weather")!.tasks[0]!.status).toBe("merged");
  w.app.fetch();
  expect(w.app.files()).toContain("src/weather-task1.txt");
  // The intent itself still waits at its gate.
  expect(w.db.delegator("weather")).toMatchObject({ stage: "spec", gate: "waiting", status: "owner" });
});

test("investigate: the delegator asks a read-only investigator and gets its answer", async () => {
  const w = world();
  await w.pass();
  w.intents.merge("intents/weather.md", intentText({ autonomy: "a1" }));
  await w.pass();
  const answer = await w.factory.investigate("weather", "Why are the checks stuck?");
  expect(answer).toMatch(/Looked into it: Why are the checks stuck\?/);
  const call = w.runner.calls.find((c) => c.role === "investigator")!;
  expect(call.prompt).toMatch(/<intent>[\s\S]*Stage: Spec/);
  expect(w.db.messages("weather/investigate/investigator").map((m) => m.chapter)).toContain("Question 1");
  await w.factory.investigate("weather", "And the logs?");
  // One investigator per intent, resumed.
  const calls = w.runner.calls.filter((c) => c.role === "investigator");
  expect(calls[0]!.resume).toBeNull();
  expect(calls[1]!.resume).toMatch(/^fake-investigator/);
  expect(w.db.agent("weather/investigate/investigator")!.round).toBe(2);
  expect(w.db.messages("weather").some((m) => m.ref?.label === "Investigator · question 2")).toBe(true);
});

test("agents: every session leaves out the owner's claude.ai connectors", async () => {
  const { ISOLATED } = await import("../src/agents.ts");
  expect(ISOLATED).toEqual({ strictMcpConfig: true, settings: { disableClaudeAiConnectors: true } });
  const src = (await import("node:fs")).readFileSync(new URL("../src/agents.ts", import.meta.url), "utf8");
  // Both places that start a session spread it.
  expect(src.match(/\.\.\.ISOLATED/g)).toHaveLength(2);
});
