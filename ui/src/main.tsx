import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { type AgentView, agentUrl, type TreeRepo, treeUrl, useJson, useVersion } from "./api.ts";
import { Chat } from "./Chat.tsx";
import { HeaderBar } from "./HeaderBar.tsx";
import { Permits } from "./Permits.tsx";
import { PrView } from "./PrView.tsx";
import { Tree } from "./Tree.tsx";
import "./style.css";

const fromHash = () => decodeURIComponent(location.hash.replace(/^#\/?/, "")) || null;
const prOf = (cur: string | null) => (cur ? /^pr\/([^/]+)\/(\d+)$/.exec(cur) : null);

function App() {
  const version = useVersion();
  const [current, setCurrent] = useState<string | null>(fromHash);
  useEffect(() => {
    const on = () => setCurrent(fromHash());
    addEventListener("hashchange", on);
    return () => removeEventListener("hashchange", on);
  }, []);
  const open = (id: string) => {
    location.hash = `/${encodeURIComponent(id)}`;
  };
  const repos = useJson<TreeRepo[]>(treeUrl, version) ?? [];
  const pr = prOf(current);
  const view = useJson<AgentView>(current && !pr && current !== "permits" ? agentUrl(current) : null, version);
  const waiting = repos.reduce((n, r) => n + r.waiting, 0);
  useEffect(() => {
    document.title = waiting ? `(${waiting}) Towercab` : "Towercab";
  }, [waiting]);
  return (
    <div className="app">
      <nav className="side" aria-label="Intents">
        <div className="side-head">
          <span>Towercab</span>
          <a className="side-link" href="#/permits" title="Connector tools you allowed">
            🔌 Permits
          </a>
          {waiting ? <span className="badge">👉 {waiting}</span> : null}
        </div>
        <Tree repos={repos} current={current} open={open} />
      </nav>
      <main className="main">
        {current === "permits" ? (
          <Permits version={version} />
        ) : pr ? (
          <PrView repo={decodeURIComponent(pr[1]!)} num={Number(pr[2])} version={version} />
        ) : view && current ? (
          <>
            <HeaderBar h={view.header} open={open} />
            <Chat key={current} id={current} messages={view.messages} running={view.running} role={view.header.agent?.role ?? "delegator"} requests={view.requests ?? []} />
          </>
        ) : (
          <div className="welcome">
            <h1>👋</h1>
            <p>Pick a delegator on the left. 👉 means it waits for you, 🤖 agents are working, 💤 it waits on something else, ✅ done.</p>
          </div>
        )}
      </main>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
