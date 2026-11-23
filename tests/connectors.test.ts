import { expect, test } from "vitest";
import { intentText, world } from "./world.ts";

async function a1() {
  const w = world();
  await w.pass();
  w.intents.merge("intents/weather.md", intentText({ autonomy: "a1" }));
  await w.pass();
  return w;
}

test("connectors: an agent asks and its delegator waits for the owner", async () => {
  const w = await a1();
  const answer = await w.factory.investigate("weather", "What does the Notion page say?");
  expect(answer).toMatch(/Waiting for the owner to allow Notion/);
  const [q] = w.db.requests("weather");
  expect(q).toMatchObject({ role: "investigator", connector: "Notion", tools: ["notion-search", "notion-fetch"], writes: [], status: "pending" });
  expect(w.db.delegator("weather")).toMatchObject({ status: "owner", next: "Allow or deny the investigator's request for Notion" });
  const card = w.db.messages("weather").find((m) => m.ref?.kind === "request")!;
  expect(card.ref).toMatchObject({ id: String(q!.id), label: "Notion: notion-search, notion-fetch" });
  // The investigator got the request tool, and no connector yet.
  const call = w.runner.calls.find((c) => c.role === "investigator")!;
  expect(call.tools?.map((t) => t.name)).toEqual(["request_connector"]);
  expect(call.connectors).toBeUndefined();
});

test("connectors: an allowed tool loads only that tool of that connector", async () => {
  const w = await a1();
  await w.factory.investigate("weather", "What does the Notion page say?");
  const q = w.db.requests("weather")[0]!;
  expect(w.factory.allowRequest(q.id)).toBe("Allowed.");
  await new Promise((r) => setTimeout(r, 50));
  await w.factory.investigate("weather", "Anything else?");
  const last = w.runner.calls.filter((c) => c.role === "investigator").at(-1)!;
  expect(last.connectors).toEqual([
    { key: "c_notion", url: "https://mcp.notion.com/mcp", id: "mcpsrv_notion", allowed: ["notion-fetch", "notion-search"], all: ["notion-search", "notion-fetch", "notion-update-page"] },
  ]);
  // Resumed by itself after the allow, and the answer reached the delegator's chat.
  expect(w.db.messages("weather").some((m) => /investigator's answer, now with Notion/.test(m.text))).toBe(true);
  expect(w.db.delegator("weather")!.status).toBe("owner"); // still at its own gate
  expect(w.db.delegator("weather")!.next).not.toMatch(/Allow or deny/);
});

test("connectors: a permit lasts for the role until revoked", async () => {
  const w = await a1();
  await w.factory.investigate("weather", "What does the Notion page say?");
  w.factory.allowRequest(w.db.requests("weather")[0]!.id);
  expect(w.db.permits("investigator").map((p) => p.tool)).toEqual(["notion-fetch", "notion-search"]);
  expect(w.db.permits("builder")).toEqual([]);
  w.factory.revokePermit("investigator", "Notion", "notion-fetch");
  expect(w.db.permits("investigator").map((p) => p.tool)).toEqual(["notion-search"]);
});

test("connectors: a denied request is told to the agent", async () => {
  const w = await a1();
  await w.factory.investigate("weather", "What does the Notion page say?");
  w.factory.denyRequest(w.db.requests("weather")[0]!.id);
  expect(w.db.permits()).toEqual([]);
  await w.factory.investigate("weather", "Go on without it.");
  const last = w.runner.calls.filter((c) => c.role === "investigator").at(-1)!;
  expect(last.prompt).toMatch(/^The owner denied your request for Notion/);
  expect(w.db.requests("weather")[0]!.told).toBe(1);
});

test("connectors: the investigator cannot ask for a tool that writes", async () => {
  const w = await a1();
  const inv = { id: "weather/investigate/investigator", delegator: "weather", role: "investigator" as const, stage: "investigate", round: 1, status: "idle" as const, session: null, created: 0 };
  expect(await w.factory.requestConnector(inv, "notion", "notion-update-page", "edit it")).toMatch(/You only read, and notion-update-page change things/);
  expect(await w.factory.requestConnector(inv, "Slack", "x", "")).toMatch(/There is no connector "Slack"/);
  const builder = { ...inv, id: "weather/spec/builder", role: "builder" as const };
  expect(await w.factory.requestConnector(builder, "notion", "notion-update-page", "edit it")).toMatch(/Asked the owner/);
  expect(w.db.requests("weather").at(-1)).toMatchObject({ role: "builder", writes: ["notion-update-page"] });
});
