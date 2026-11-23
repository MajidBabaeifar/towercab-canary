// CHAT-3..7: the page and its API, on 127.0.0.1 only.

import { existsSync, readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { extname, join, normalize } from "node:path";
import type { Db } from "./db.ts";
import type { ConnectorCatalog } from "./connectors.ts";
import type { Forge } from "./forge.ts";
import type { Factory } from "./pipeline.ts";
import { header, tree } from "./view.ts";

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".png": "image/png",
};

function json(res: ServerResponse, code: number, body: unknown) {
  res.writeHead(code, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

async function body(req: IncomingMessage): Promise<Record<string, string>> {
  let s = "";
  for await (const c of req) s += c;
  return s ? (JSON.parse(s) as Record<string, string>) : {};
}

export function serve(d: { db: Db; factory: Factory; forge?: Forge; catalog?: ConnectorCatalog; port: number; uiDir: string }): Server {
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    const p = url.pathname;
    try {
      if (p === "/api/tree") return json(res, 200, tree(d.db));
      if (p === "/api/events") {
        res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
        res.write(": hi\n\n");
        const on = (id: string) => res.write(`data: ${JSON.stringify({ delegator: id })}\n\n`);
        d.db.bus.on("changed", on);
        const ping = setInterval(() => res.write(": ping\n\n"), 25_000);
        req.on("close", () => {
          d.db.bus.off("changed", on);
          clearInterval(ping);
        });
        return;
      }
      // DEL-25: the owner answers a connector request, and sees or revokes permits.
      const rq = /^\/api\/request\/(\d+)\/(allow|deny)$/.exec(p);
      if (rq && req.method === "POST")
        return json(res, 200, { text: rq[2] === "allow" ? d.factory.allowRequest(Number(rq[1])) : d.factory.denyRequest(Number(rq[1])) });
      if (p === "/api/permits" && req.method === "GET")
        return json(res, 200, { permits: d.db.permits(), connectors: d.catalog ? await d.catalog.list().catch(() => []) : [] });
      if (p === "/api/permits/revoke" && req.method === "POST") {
        const b = await body(req);
        d.factory.revokePermit(String(b.role), String(b.connector), String(b.tool));
        return json(res, 200, { ok: true });
      }
      const pr = /^\/api\/pr\/([^/]+)\/(\d+)$/.exec(p);
      if (pr && d.forge) {
        const found = d.forge.localPr(decodeURIComponent(pr[1]!), Number(pr[2]));
        return found ? json(res, 200, found) : json(res, 404, { error: "No such pull request." });
      }
      const m = /^\/api\/agent\/(.+?)(\/message|\/approve|\/start)?$/.exec(p);
      if (m) {
        const id = decodeURIComponent(m[1]!);
        const h = header(d.db, id);
        if (!h) return json(res, 404, { error: "No such agent." });
        if (!m[2] && req.method === "GET")
          return json(res, 200, {
            header: h,
            messages: d.db.messages(id),
            running: d.db.agent(id)?.status === "running",
            requests: h.agent ? [] : d.db.requests(h.delegator),
          });
        if (m[2] === "/message" && req.method === "POST") {
          if (h.agent) return json(res, 400, { error: "You talk only to the delegator." });
          const text = String((await body(req)).text ?? "").trim();
          if (!text) return json(res, 400, { error: "Write something first." });
          void d.factory.talk(id, text);
          return json(res, 202, { ok: true });
        }
        if (m[2] === "/approve" && req.method === "POST") return json(res, 200, { text: d.factory.approve(h.delegator) });
        if (m[2] === "/start" && req.method === "POST") return json(res, 200, { text: d.factory.start(h.delegator) });
      }
      if (p.startsWith("/api/")) return json(res, 404, { error: "Not found." });
      // The built page; any other path is the app.
      const file = normalize(join(d.uiDir, p === "/" ? "index.html" : p));
      const f = file.startsWith(d.uiDir) && existsSync(file) && extname(file) ? file : join(d.uiDir, "index.html");
      if (!existsSync(f)) {
        res.writeHead(503, { "content-type": "text/plain" });
        return res.end("The page isn't built yet: run npm run build.");
      }
      res.writeHead(200, { "content-type": TYPES[extname(f)] ?? "application/octet-stream" });
      res.end(readFileSync(f));
    } catch (e) {
      json(res, 500, { error: (e as Error).message });
    }
  });
  server.listen(d.port, "127.0.0.1");
  return server;
}
