import { expect, test } from "vitest";
import { parseIntent } from "../src/intents.ts";
import { intentText, world } from "./world.ts";

test("reads front matter and autonomy", () => {
  const i = parseIntent("intents/w.md", intentText({ autonomy: "a2", short: "Home weather" }))!;
  expect(i).toMatchObject({ title: "Show the weather on the home page", repo: "app", autonomy: 2, kind: "feature", short: "Home weather" });
  expect(parseIntent("x.md", "no front matter")).toBeNull();
  expect(parseIntent("x.md", "---\nrepo: app\nautonomy: 9\n---\n# Heading title\n")!.autonomy).toBe(4);
});

test("first sync records existing intents without starting them", async () => {
  const w = world();
  w.intents.merge("intents/old.md", intentText());
  await w.factory.syncIntents();
  expect(w.db.babysitters()).toHaveLength(0);
  w.intents.merge("intents/new.md", intentText());
  w.intents.fetch();
  await w.factory.syncIntents();
  expect(w.db.babysitters().map((b) => b.id)).toEqual(["new"]);
  // Each intent starts once, ever.
  await w.factory.syncIntents();
  expect(w.db.babysitters()).toHaveLength(1);
});
