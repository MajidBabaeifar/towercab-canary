import { expect, test } from "vitest";
import { parseIntent } from "../src/intents.ts";
import { mapAutonomy } from "../src/mapper.ts";
import { world } from "./world.ts";

const earlier = (fm: string, title = "Herald shows readable CI job names") =>
  `---\nrepo: herald\nu: 3\ni: 3\n${fm}source: me\n---\n\n# Intent: ${title}\n\n## Problem\nIts CI jobs show bare ids.\n`;

test("mapper: an earlier intent reads its title, repo and autonomy", () => {
  const i = parseIntent("intents/261025-1407-2-herald-readable-ci-job-names/intent.md", earlier("a: 5\n"))!;
  expect(i).toMatchObject({ title: "Herald shows readable CI job names", repo: "herald", autonomy: 4, kind: "feature" });
  expect(i.imported).toMatchObject({ stage: "intent", waiting: null, parked: false, priority: 9 });
  expect([mapAutonomy("1"), mapAutonomy("3"), mapAutonomy("5"), mapAutonomy(undefined)]).toEqual([1, 3, 4, 2]);
});

test("mapper: stage, waiting and pull requests carry over", () => {
  const i = parseIntent(
    "intents/x/intent.md",
    earlier(
      'a: 3\nstage: code\nspec_pr: https://github.com/o/herald/pull/14\nplan_pr: https://github.com/o/intents/pull/145\npr: https://github.com/o/herald/pull/16\nwaiting: "approve plan"\n',
    ),
  )!;
  expect(i.imported).toMatchObject({ stage: "build", waiting: "approve plan", atGate: true });
  expect(i.imported!.prs).toEqual({
    spec: { num: 14, url: "https://github.com/o/herald/pull/14", verdict: null, rounds: 0 },
    plan: { num: 145, url: "https://github.com/o/intents/pull/145", verdict: null, rounds: 0 },
    build: { num: 16, url: "https://github.com/o/herald/pull/16", verdict: null, rounds: 0 },
  });
  expect(parseIntent("intents/y/intent.md", earlier("stage: dropped\n"))!.imported).toMatchObject({ stage: "done", closed: true });
  expect(parseIntent("intents/z/intent.md", earlier("").replace("u: 3\ni: 3", "u: 1\ni: 2"))!.imported).toMatchObject({ parked: true, priority: 5 });
});

test("mapper: only intent.md counts in a folder per intent", async () => {
  const w = world({ startExisting: true });
  w.intents.merge("intents/261025-1407-ci-names/intent.md", earlier("a: 5\n"));
  w.intents.merge("intents/261025-1407-ci-names/plan.md", "# Plan\n");
  w.intents.fetch();
  const paths = await w.factory["d"].intents.sync();
  expect(paths).toEqual(["intents/261025-1407-ci-names/intent.md"]);
});

test("mapper: an imported intent mid-way is held at its stage with its pull requests", async () => {
  const w = world({ startExisting: true });
  w.intents.merge(
    "intents/261106-1003-faster-login/intent.md",
    earlier('a: 5\nstage: spec\nspec_pr: https://github.com/o/app/pull/38\nwaiting: "approve spec"\n', "App logs me in faster").replace("repo: herald", "repo: app"),
  );
  await w.pass(2);
  const b = w.db.babysitter("261106-1003-faster-login")!;
  expect(b).toMatchObject({ stage: "spec", status: "owner", gate: "waiting", held: 1 });
  expect(b.prs.spec?.num).toBe(38);
  // Held: no agent ran.
  expect(w.runner.calls).toHaveLength(0);
  const said = w.db.messages(b.id);
  expect(said.some((m) => m.ref?.kind === "pr" && m.ref.id === "https://github.com/o/app/pull/38")).toBe(true);
});

test("hold: a held intent waits until the owner says start", async () => {
  const w = world({ startExisting: true });
  w.cfg.hold = true;
  w.intents.merge("intents/weather.md", "---\ntitle: Show the weather\nrepo: app\nautonomy: a1\n---\n\nWeather.\n");
  await w.pass(2);
  expect(w.db.babysitter("weather")).toMatchObject({ stage: "intent", status: "waiting", held: 1 });
  expect(w.runner.calls).toHaveLength(0);
  expect(w.factory.start("weather")).toBe("Started.");
  await w.factory.settle();
  expect(w.db.babysitter("weather")).toMatchObject({ stage: "spec", status: "owner", gate: "waiting", held: 0 });
});
