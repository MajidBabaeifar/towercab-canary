// CHAT-1, CHAT-2: the sidebar as a foldable tree, like a file explorer.

import { useState } from "react";
import type { TreeRepo } from "./api.ts";

function useFolded(): [(k: string) => boolean, (k: string) => void] {
  const read = (): Record<string, boolean> => {
    try {
      return JSON.parse(localStorage.getItem("folded") ?? "{}") as Record<string, boolean>;
    } catch {
      return {};
    }
  };
  const [f, setF] = useState(read);
  const toggle = (k: string) =>
    setF((cur) => {
      const n = { ...cur, [k]: !cur[k] };
      try {
        localStorage.setItem("folded", JSON.stringify(n));
      } catch {
        // Folding still works for this visit.
      }
      return n;
    });
  return [(k) => Boolean(f[k]), toggle];
}

function Chevron({ open, hidden }: { open: boolean; hidden?: boolean }) {
  return <span className={`chev${hidden ? " none" : ""}`}>{open ? "▾" : "▸"}</span>;
}

export function Tree({ repos, current, open }: { repos: TreeRepo[]; current: string | null; open: (id: string) => void }) {
  const [folded, toggle] = useFolded();
  if (!repos.length)
    return <p className="empty">No intents yet. Merge one into the intents repo and its babysitter shows up here.</p>;
  return (
    <ul className="tree" role="tree">
      {repos.map((r) => {
        const rk = `r:${r.repo}`;
        return (
          <li key={r.repo} role="treeitem" aria-expanded={!folded(rk)}>
            <button type="button" className="row depth0" onClick={() => toggle(rk)}>
              <Chevron open={!folded(rk)} />
              <span className="name repo">{r.repo}</span>
              {r.waiting ? <span className="badge">👉 {r.waiting}</span> : null}
            </button>
            {folded(rk) ? null : (
              <ul role="group">
                {r.sections.map((s) => {
                  const sk = `${rk}/${s.status}`;
                  return (
                    <li key={s.status} role="treeitem" aria-expanded={!folded(sk)}>
                      <button type="button" className="row depth1" onClick={() => toggle(sk)}>
                        <Chevron open={!folded(sk)} />
                        <span className="name section">
                          {s.emoji} {s.label}
                        </span>
                        <span className="count">{s.babysitters.length}</span>
                      </button>
                      {folded(sk) ? null : (
                        <ul role="group">
                          {s.babysitters.map((b) => {
                            const bk = `b:${b.id}`;
                            const kids = b.agents.length > 0;
                            return (
                              <li key={b.id} role="treeitem" aria-expanded={kids ? !folded(bk) : undefined}>
                                <div className={`row depth2${current === b.id ? " on" : ""}`}>
                                  <button type="button" className="chev-btn" aria-label={folded(bk) ? "Show agents" : "Hide agents"} onClick={() => kids && toggle(bk)}>
                                    <Chevron open={!folded(bk)} hidden={!kids} />
                                  </button>
                                  <button type="button" className="pick" onClick={() => open(b.id)} title={`${b.label} · ${b.stage}`}>
                                    <span className="emoji">{b.emoji}</span>
                                    <span className="name">{b.label}</span>
                                    <span className="stage">{b.stage}</span>
                                  </button>
                                </div>
                                {kids && !folded(bk) ? (
                                  <ul role="group">
                                    {b.agents.map((a) => (
                                      <li key={a.id} role="treeitem">
                                        <button type="button" className={`row depth3${current === a.id ? " on" : ""}`} onClick={() => open(a.id)}>
                                          <span className="emoji">{a.emoji}</span>
                                          <span className="name agent">{a.label}</span>
                                        </button>
                                      </li>
                                    ))}
                                  </ul>
                                ) : null}
                              </li>
                            );
                          })}
                        </ul>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </li>
        );
      })}
    </ul>
  );
}
