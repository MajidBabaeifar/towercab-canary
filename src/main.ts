// The program: delegator [--config file] [--fake] [--port n]

import { existsSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { FakeRunner, SdkRunner } from "./agents.ts";
import { loadConfig } from "./config.ts";
import { Db } from "./db.ts";
import { Forge } from "./forge.ts";
import { FakeCatalog, SdkCatalog } from "./connectors.ts";
import { GitHubReader } from "./github.ts";
import { IntentSource } from "./intents.ts";
import { Factory } from "./pipeline.ts";
import { serve } from "./server.ts";

const args = process.argv.slice(2);
const flag = (n: string) => {
  const i = args.indexOf(n);
  return i >= 0 ? args[i + 1] : undefined;
};
const file = flag("--config") ?? (existsSync("towercab.config.json") ? "towercab.config.json" : null);
const cfg = loadConfig(file ? resolve(file) : null, {
  ...(args.includes("--fake") ? { fake: true } : {}),
  ...(flag("--port") ? { port: Number(flag("--port")) } : {}),
});
const db = new Db(join(cfg.dataDir, "towercab.db"));
const forge = new Forge(cfg.dataDir);
const scratchDir = join(cfg.dataDir, "scratch", "_connectors");
mkdirSync(scratchDir, { recursive: true });
const catalog = cfg.fake ? new FakeCatalog() : new SdkCatalog(scratchDir);
const factory = new Factory({
  db,
  cfg,
  forge,
  runner: cfg.fake ? new FakeRunner(undefined, 2500) : new SdkRunner(),
  intents: new IntentSource(cfg),
  github: new GitHubReader(),
  catalog,
  log: (l) => console.log(`${new Date().toISOString()} ${l}`),
});
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
serve({ db, factory, forge, catalog, port: cfg.port, uiDir: join(root, "ui", "dist") });
console.log(`Towercab on http://127.0.0.1:${cfg.port}${cfg.fake ? " (fake agents)" : ""}, data in ${cfg.dataDir}`);

const loop = () => factory.tick().catch((e: Error) => console.error(e.message));
void loop();
setInterval(loop, 3000);
