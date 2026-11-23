import { expect, test } from "vitest";
import { header, tree } from "../src/view.ts";
import { intentText, world } from "./world.ts";

test("groups by repo and status", async () => {
  const w = world();
  await w.pass();
  w.intents.merge("intents/weather.md", intentText({ autonomy: "a1", short: "Home weather" }));
  w.intents.merge("intents/login.md", intentText({ autonomy: "a4", title: "Faster login page" }));
  await w.pass();
  const t = tree(w.db);
  expect(t.map((r) => r.repo)).toEqual(["app"]);
  expect(t[0]!.waiting).toBe(1);
  expect(t[0]!.sections.map((s) => `${s.emoji} ${s.label}`)).toEqual(["👉 Waiting on you", "✅ Done"]);
  const weather = t[0]!.sections[0]!.babysitters[0]!;
  expect(weather).toMatchObject({ label: "Home weather", emoji: "👉" });
  expect(weather.agents.map((a) => `${a.emoji} ${a.label}`)).toEqual(["💤 Builder · Spec · r2", "💤 Verifier · Spec · r2"]);
  expect(t[0]!.sections[1]!.babysitters[0]!.label).toBe("Faster login page");
});

test("the header shows the stage track, the next step and the PRs", async () => {
  const w = world();
  await w.pass();
  w.intents.merge("intents/weather.md", intentText({ autonomy: "a2" }));
  await w.pass();
  const h = header(w.db, "weather")!;
  expect(h.track.map((s) => `${s.key}:${s.state}`)).toEqual([
    "intent:done", "spec:done", "plan:current", "build:todo", "deploy:todo", "watch:todo", "done:todo",
  ]);
  expect(h).toMatchObject({ repo: "app", autonomy: 2, gate: "waiting", next: expect.stringMatching(/Approve the plan/) });
  expect(h.prs.map((p) => p.stage)).toEqual(["Spec", "Plan"]);
  expect(header(w.db, "weather/spec/builder")!.agent).toMatchObject({ role: "builder", stage: "Spec" });
});
