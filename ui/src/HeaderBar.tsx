// CHAT-4, CHAT-5: where things stand, above every chat.

import { useState } from "react";
import type { Header } from "../../src/view.ts";
import { agentUrl, post, prHref } from "./api.ts";

const AUTONOMY = ["", "stops at the spec", "stops at the plan", "stops at the merge", "never stops"];

export function HeaderBar({ h, open }: { h: Header; open: (id: string) => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const act = async (what: "approve" | "start") => {
    setBusy(true);
    setErr(null);
    try {
      await post(`${agentUrl(h.delegator)}/${what}`);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const pr = h.prs.find((p) => p.key === h.stage) ?? h.prs.at(-1);
  const role = { builder: "Builder", verifier: "Verifier", investigator: "Investigator" }[h.agent?.role ?? ""] ?? "";
  return (
    <header className={`head${h.agent ? " sub" : ""}`}>
      {h.agent ? (
        <div className="sub-banner">
          {h.agent.role === "builder" ? "🛠" : h.agent.role === "investigator" ? "🔍" : "🔎"} You are reading the{" "}
          <b>{role.toLowerCase()}</b>
          {h.agent.role === "investigator" ? ", who reads anything and changes nothing" : ` of ${h.agent.stage}`}
          {h.agent.status === "running" ? ", working now" : ""}. Read-only.{" "}
          <button type="button" className="link" onClick={() => open(h.delegator)}>
            ← Back to the delegator
          </button>
        </div>
      ) : null}
      <div className="head-top">
        <span className="head-emoji" aria-hidden="true">
          {h.agent ? h.agent.emoji : h.emoji}
        </span>
        <div className="head-titles">
          <h1>
            {h.agent ? (
              <>
                <button type="button" className="link" onClick={() => open(h.delegator)}>
                  {h.short}
                </button>{" "}
                <span className="muted">/ {role} · {h.agent.stage} · round {h.agent.round}</span>
              </>
            ) : (
              h.short
            )}
          </h1>
          <p className="muted full">{h.title}</p>
        </div>
        <div className="chips">
          <span className="chip">{h.repo}</span>
          <span className="chip">{h.kind}</span>
          <span className="chip" title={AUTONOMY[h.autonomy]}>
            a{h.autonomy} · {AUTONOMY[h.autonomy]}
          </span>
        </div>
      </div>
      <ol className="track" aria-label="Stages">
        {h.track.map((s) => (
          <li key={s.key} className={`step ${s.state}`} aria-current={s.state === "current" ? "step" : undefined}>
            {s.label}
          </li>
        ))}
      </ol>
      <div className="head-next">
        <span>
          <b>Next:</b> {h.next}
        </span>
        {h.prs.length ? (
          <span className="prs">
            {h.prs.map((p) => (
              <a
                key={p.key}
                href={p.url.startsWith("/pr/") ? prHref(p.url) : p.url}
                target={p.url.startsWith("http") ? "_blank" : undefined}
                rel="noreferrer"
                title={p.url}
              >
                ⇄ {p.stage} #{p.num}
                {p.verdict ? ` · ${p.verdict === "pass" ? "✔" : "✖"} ${p.rounds}r` : ""}
              </a>
            ))}
          </span>
        ) : null}
        {h.held && h.gate !== "waiting" && !h.agent && h.status !== "done" ? (
          <button type="button" className="approve" disabled={busy} onClick={() => act("start")} title="Let the delegator take it from here">
            {busy ? "Starting…" : "Start"}
          </button>
        ) : null}
        {h.gate === "waiting" && !h.agent ? (
          <button type="button" className="approve" disabled={busy} onClick={() => act("approve")} title={pr ? `Merge ${pr.stage} #${pr.num}` : undefined}>
            {busy ? "Approving…" : `Approve ${pr?.stage ?? ""}`}
          </button>
        ) : null}
      </div>
      {h.note ? <p className="note">⚠ {h.note}</p> : null}
      {err ? <p className="note">{err}</p> : null}
    </header>
  );
}
