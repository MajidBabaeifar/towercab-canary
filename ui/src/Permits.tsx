// DEL-25: the connector tools the owner allowed, by role, with Revoke; and the connectors there are.

import type { Connector } from "../../src/connectors.ts";
import type { Permit } from "../../src/types.ts";
import { post, useJson } from "./api.ts";

export function Permits({ version }: { version: number }) {
  const data = useJson<{ permits: Permit[]; connectors: Connector[] }>("/api/permits", version);
  if (!data) return <div className="welcome">Loading permits…</div>;
  const roles = ["investigator", "builder"];
  const readOnly = (c: string, t: string) => data.connectors.find((x) => x.name === c)?.tools.find((x) => x.name === t)?.readOnly;
  return (
    <div className="pr-view">
      <header className="head">
        <div className="head-top">
          <span className="head-emoji">🔌</span>
          <div className="head-titles">
            <h1>Connector permits</h1>
            <p className="muted full">
              Agents get none of your claude.ai connectors unless they ask and you allow. An allowed tool stays with
              that role, in every intent, until you revoke it.
            </p>
          </div>
        </div>
      </header>
      <div className="pr-body">
        {roles.map((role) => {
          const ps = data.permits.filter((p) => p.role === role);
          return (
            <section key={role}>
              <h2 className="pr-h">{role === "investigator" ? "🔍 Investigators" : "🛠 Builders"}</h2>
              {ps.length ? (
                <ul className="permits">
                  {ps.map((p) => (
                    <li key={`${p.connector}/${p.tool}`}>
                      <span>
                        <b>{p.connector}</b> · {p.tool}
                        {readOnly(p.connector, p.tool) === false ? <span className="writes"> · writes</span> : null}
                        <span className="muted"> · since {new Date(p.at).toLocaleDateString()}</span>
                      </span>
                      <button type="button" className="deny" onClick={() => post("/api/permits/revoke", p)}>
                        Revoke
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="muted">Nothing allowed.</p>
              )}
            </section>
          );
        })}
        <section>
          <h2 className="pr-h">Your connectors</h2>
          <p className="muted">
            {data.connectors.length
              ? data.connectors.map((c) => `${c.name} (${c.tools.length} tools, ${c.tools.filter((t) => t.readOnly).length} read-only)`).join(" · ")
              : "None connected, or not read yet."}
          </p>
        </section>
      </div>
    </div>
  );
}
