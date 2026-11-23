import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { FakeRunner } from "../src/agents.ts";
import { Db } from "../src/db.ts";
import { Forge } from "../src/forge.ts";
import { IntentSource } from "../src/intents.ts";
import { Factory } from "../src/pipeline.ts";
import { tmp, intentText, world } from "./world.ts";

/** Starts a world with one intent merged after the first sync. */
async function started(o: Parameters<typeof world>[0] = {}, intent = intentText()) {
  const w = world(o);
  await w.pass();
  w.intents.merge("intents/weather.md", intent);
  await w.pass();
  return w;
}

test("an a4 intent runs every stage to done", async () => {
  const w = await started();
  const b = w.db.babysitter("weather")!;
  expect(b).toMatchObject({ stage: "done", status: "done" });
  w.app.fetch();
  expect(w.app.files()).toEqual(expect.arrayContaining(["specs/weather.md", "plans/weather.md", "src/weather.txt"]));
  expect(Object.keys(b.prs)).toEqual(["spec", "plan", "build"]);
});

test("the verifier sends work back and the builder is resumed", async () => {
  const w = await started();
  const builder = w.runner.calls.filter((c) => c.role === "builder" && c.fake?.stage === "spec");
  expect(builder.map((c) => c.fake?.round)).toEqual([1, 2]);
  expect(builder[0]!.resume).toBeNull();
  expect(builder[1]!.resume).toBeTruthy();
  expect(builder[1]!.prompt).toMatch(/verifier found/);
  // At most three rounds.
  const w2 = await started({ runner: new FakeRunner(() => "changes") });
  expect(w2.runner.calls.filter((c) => c.role === "verifier" && c.fake?.stage === "spec")).toHaveLength(3);
});

test("each stage opens one PR with one verifier comment", async () => {
  const w = await started({}, intentText({ autonomy: "a1" }));
  const b = w.db.babysitter("weather")!;
  expect(b).toMatchObject({ stage: "spec", gate: "waiting", status: "owner" });
  expect(b.prs.spec).toMatchObject({ verdict: "pass", rounds: 2 });
  const said = w.db.messages("weather").map((m) => m.text).join("\n");
  expect(said).toMatch(/ready for you/);
});

test("a failing verdict stops at the gate even at a4", async () => {
  const w = await started({ runner: new FakeRunner(() => "changes") });
  expect(w.db.babysitter("weather")).toMatchObject({ stage: "spec", gate: "waiting", status: "owner" });
});

test("owner feedback starts a new round", async () => {
  const w = await started({}, intentText({ autonomy: "a1" }));
  const before = w.runner.calls.length;
  expect(w.factory.requestChanges("weather", "Add a failure case.")).toMatch(/builder/);
  await w.factory.settle();
  const first = w.runner.calls.slice(before).find((c) => c.role === "builder")!;
  expect(first.resume).toBeTruthy();
  expect(first.prompt).toMatch(/owner asks for changes:\n\nAdd a failure case/);
  expect(w.db.babysitter("weather")).toMatchObject({ gate: "waiting", status: "owner" });
  // Approving merges the spec and the plan starts; a1 stops again at the plan's gate.
  w.factory.approve("weather");
  await w.factory.settle();
  expect(w.db.babysitter("weather")).toMatchObject({ stage: "plan", gate: "waiting" });
});

test("owner talks to the babysitter, which approves through its tool", async () => {
  const w = await started({}, intentText({ autonomy: "a2" }));
  expect(w.db.babysitter("weather")).toMatchObject({ stage: "plan", gate: "waiting" });
  await w.factory.talk("weather", "approve");
  await w.factory.settle();
  expect(w.db.babysitter("weather")).toMatchObject({ stage: "build", gate: "waiting" });
});

test("a failing watch rolls back and waits on the owner", async () => {
  const marker = join(tmp(), "rolled");
  const w = await started({ repo: { watch: "exit 1", rollback: `touch ${marker}`, watchMinutes: 1 } });
  await w.pass();
  expect(w.db.babysitter("weather")).toMatchObject({ stage: "rollback", status: "owner" });
});

test("a healthy watch ends in done", async () => {
  const w = await started({ repo: { watch: "true", watchMinutes: 1, watchEverySeconds: 10 } });
  expect(w.db.babysitter("weather")).toMatchObject({ stage: "watch", status: "waiting" });
  await w.pass();
  expect(w.db.babysitter("weather")!.stage).toBe("watch");
  w.advance(61_000);
  await w.pass();
  expect(w.db.babysitter("weather")).toMatchObject({ stage: "done", status: "done" });
});

test("status follows the work", async () => {
  const w = world({ runner: new FakeRunner(() => "pass") });
  await w.pass();
  w.intents.merge("intents/weather.md", intentText({ autonomy: "a1" }));
  w.intents.fetch();
  await w.factory.tick();
  expect(w.db.babysitter("weather")!.status).toBe("working");
  await w.factory.settle();
  expect(w.db.babysitter("weather")!.status).toBe("owner");
  const agents = w.db.agents("weather").filter((a) => a.role !== "babysitter");
  expect(agents.map((a) => [a.role, a.status])).toEqual([["builder", "idle"], ["verifier", "idle"]]);
});

test("a restart resumes the stage", async () => {
  const w = await started({}, intentText({ autonomy: "a1" }));
  w.factory.approve("weather");
  // A new process: same database and data, the plan carries on from where it was.
  const f2 = new Factory({ db: w.db, cfg: w.cfg, forge: new Forge(w.cfg.dataDir), runner: w.runner, intents: new IntentSource(w.cfg) });
  await w.factory.settle();
  w.db.updateBabysitter("weather", { gate: "none", status: "working" });
  await f2.tick();
  await f2.settle();
  expect(w.db.babysitter("weather")).toMatchObject({ stage: "plan", gate: "waiting" });
});

test("an unknown repo waits on the owner with the reason", async () => {
  const w = world();
  await w.pass();
  w.intents.merge("intents/x.md", intentText({ repo: "nope" }));
  await w.pass();
  expect(w.db.babysitter("x")).toMatchObject({ status: "owner", note: expect.stringMatching(/not in the config/) });
});

void Db;
void writeFileSync;
