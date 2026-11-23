import { expect, test } from "vitest";
import { withChapters } from "../ui/src/Chat.tsx";
import { intentText, world } from "./world.ts";

async function a1() {
  const w = world();
  await w.pass();
  w.intents.merge("intents/weather.md", intentText({ autonomy: "a1" }));
  await w.pass();
  return w;
}

test("chat: babysitter messages fall in stage chapters, sub-agent messages in rounds", async () => {
  const w = await a1();
  const chapters = [...new Set(w.db.messages("weather").map((m) => m.chapter))];
  expect(chapters).toEqual(["Intent", "Spec"]);
  const builder = [...new Set(w.db.messages("weather/spec/builder").map((m) => m.chapter))];
  expect(builder).toEqual(["Round 1", "Round 2"]);
  const items = withChapters(w.db.messages("weather"));
  expect(items.filter((i) => i.kind === "chapter").map((i) => (i.kind === "chapter" ? i.title : ""))).toEqual(["Intent", "Spec"]);
});

test("chat: the babysitter links each builder, verifier round and pull request", async () => {
  const w = await a1();
  const refs = w.db.messages("weather").flatMap((m) => (m.ref ? [m.ref] : []));
  expect(refs.map((r) => `${r.kind} ${r.label}`)).toEqual([
    "agent Builder · Spec · round 1",
    "agent Verifier · Spec · round 1",
    "agent Builder · Spec · round 2",
    "agent Verifier · Spec · round 2",
    "pr Spec #1",
  ]);
  expect(refs[0]!.id).toBe("weather/spec/builder");
});

test("chat: a sub-agent's tool calls keep what they answered", async () => {
  const w = await a1();
  const tools = w.db.messages("weather/spec/builder").flatMap((m) => m.tools);
  expect(tools.length).toBeGreaterThan(2);
  expect(tools.every((t) => t.id && t.output !== undefined)).toBe(true);
});

test("chat: a local pull request keeps its diff and the verifier's report", async () => {
  const w = await a1();
  const b = w.db.babysitter("weather")!;
  expect(b.prs.spec?.url).toBe("/pr/app/1");
  const pr = w.factory["d"].forge.localPr("app", 1)!;
  expect(pr).toMatchObject({ state: "open", branch: "tc/weather-spec", base: "main" });
  expect(pr.diff).toMatch(/\+\+\+ b\/specs\/weather\.md/);
  expect(pr.comments[0]!.text).toMatch(/Verifier report/);
  w.factory.approve("weather");
  await w.factory.settle();
  expect(w.factory["d"].forge.localPr("app", 1)!.state).toBe("merged");
});
