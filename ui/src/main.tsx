import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { type AgentView, agentUrl, type TreeRepo, treeUrl, useJson, useVersion } from "./api.ts";
import { Chat } from "./Chat.tsx";
import { HeaderBar } from "./HeaderBar.tsx";
import { Tree } from "./Tree.tsx";
import "./style.css";

const fromHash = () => decodeURIComponent(location.hash.replace(/^#\/?/, "")) || null;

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
  const view = useJson<AgentView>(current ? agentUrl(current) : null, version);
  const waiting = repos.reduce((n, r) => n + r.waiting, 0);
  useEffect(() => {
    document.title = waiting ? `(${waiting}) Babysitter` : "Babysitter";
  }, [waiting]);
  return (
    <div className="app">
      <nav className="side" aria-label="Intents">
        <div className="side-head">
          <span>Babysitter</span>
          {waiting ? <span className="badge">👉 {waiting}</span> : null}
        </div>
        <Tree repos={repos} current={current} open={open} />
      </nav>
      <main className="main">
        {view && current ? (
          <>
            <HeaderBar h={view.header} open={open} />
            <Chat key={current} id={current} messages={view.messages} running={view.running} readOnly={Boolean(view.header.agent)} />
          </>
        ) : (
          <div className="welcome">
            <h1>👋</h1>
            <p>Pick a babysitter on the left. 👉 means it waits for you, 🤖 agents are working, 💤 it waits on something else, ✅ done.</p>
          </div>
        )}
      </main>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
