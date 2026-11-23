// CHAT-11: a pull request in a local repo, shown inside the page: its diff, the verifier's report, its state.

import type { LocalPr } from "../../src/forge.ts";
import { useJson } from "./api.ts";

function DiffLine({ l }: { l: string }) {
  const c = l.startsWith("+++") || l.startsWith("---") ? "meta" : l.startsWith("+") ? "add" : l.startsWith("-") ? "del" : l.startsWith("@@") ? "hunk" : l.startsWith("diff ") ? "file" : "";
  return <div className={`dl ${c}`}>{l || " "}</div>;
}

export function PrView({ repo, num, version }: { repo: string; num: number; version: number }) {
  const pr = useJson<LocalPr>(`/api/pr/${encodeURIComponent(repo)}/${num}`, version);
  if (!pr) return <div className="welcome">Loading pull request…</div>;
  return (
    <div className="pr-view">
      <header className="head">
        <div className="head-top">
          <span className="head-emoji">{pr.state === "merged" ? "🟣" : "🟢"}</span>
          <div className="head-titles">
            <h1>
              {pr.title} <span className="muted">#{pr.num}</span>
            </h1>
            <p className="muted full">
              {pr.state === "merged" ? "Merged" : "Open"} · {pr.branch} → {pr.base} · {repo} (a local repo, so this page stands in for GitHub)
            </p>
          </div>
          <button type="button" className="link" onClick={() => history.back()}>
            ← Back
          </button>
        </div>
      </header>
      <div className="pr-body">
        <pre className="pr-desc">{pr.body}</pre>
        {pr.comments.map((c) => (
          <div key={c.at} className="pr-comment">
            <div className="who">Towercab · {new Date(c.at).toLocaleString()}</div>
            <div className="text">{c.text.replace(/\*\*/g, "")}</div>
          </div>
        ))}
        <h2 className="pr-h">Files changed</h2>
        <div className="diff">{pr.diff ? pr.diff.split("\n").map((l, i) => <DiffLine key={i} l={l} />) : <p className="muted">No changes.</p>}</div>
      </div>
    </div>
  );
}
