// The page's side of the API (CHAT-6: live through server-sent events).

import { useEffect, useState } from "react";
import type { ConnectorRequest, Message } from "../../src/types.ts";
import type { Header, TreeRepo } from "../../src/view.ts";

export interface AgentView {
  header: Header;
  messages: Message[];
  running: boolean;
  /** DEL-25: this delegator's connector requests, for their cards. */
  requests: ConnectorRequest[];
}

/** A counter that goes up whenever anything changed on the server. */
export function useVersion(): number {
  const [v, setV] = useState(0);
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | null = null;
    const es = new EventSource("/api/events");
    es.onmessage = () => {
      if (t) return;
      t = setTimeout(() => {
        t = null;
        setV((x) => x + 1);
      }, 150);
    };
    return () => es.close();
  }, []);
  return v;
}

export function useJson<T>(url: string | null, version: number): T | null {
  const [data, setData] = useState<T | null>(null);
  useEffect(() => {
    if (!url) return setData(null);
    let live = true;
    fetch(url)
      .then((r) => (r.ok ? (r.json() as Promise<T>) : null))
      .then((d) => live && setData(d))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [url, version]);
  return data;
}

export const treeUrl = "/api/tree";
export const agentUrl = (id: string) => `/api/agent/${encodeURIComponent(id)}`;

export async function post(url: string, body: unknown = {}): Promise<void> {
  const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(((await r.json()) as { error?: string }).error ?? r.statusText);
}

export type { TreeRepo };

/** CHAT-11: a local pull request (`/pr/<repo>/<num>`) opens inside the page. */
export const prHref = (url: string) => `#${url}`;
