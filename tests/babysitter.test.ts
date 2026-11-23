import { expect, test } from "vitest";
import { intentText, world } from "./world.ts";

test("the babysitter has only its own tools", async () => {
  const w = world();
  await w.pass();
  w.intents.merge("intents/weather.md", intentText({ autonomy: "a1" }));
  await w.pass();
  await w.factory.talk("weather", "where are we?");
  const call = w.runner.calls.find((c) => c.role === "babysitter")!;
  expect(call.tools!.map((t) => t.name)).toEqual(["get_status", "github_pr", "github_log", "fix_ci", "delegate", "merge_task", "start", "approve_gate", "request_changes", "retry", "close"]);
  expect(call.prompt).toMatch(/<state>[\s\S]*Stage: Spec[\s\S]*Waiting at the gate/);
  const said = w.db.messages("weather").slice(-2);
  expect(said.map((m) => m.role)).toEqual(["user", "assistant"]);
});
