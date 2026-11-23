// CHAT-3, CHAT-8..10: the chat, on assistant-ui's primitives. The owner writes only to delegators; sub-agents
// are read-only. Messages fall into chapters (a stage, or a round), and a message can link to a sub-agent's
// chat or a pull request.

import {
  AssistantRuntimeProvider,
  ComposerPrimitive,
  MessagePrimitive,
  ThreadPrimitive,
  useExternalStoreRuntime,
  type AppendMessage,
  type TextMessagePartProps,
  type ThreadMessageLike,
  type ToolCallMessagePartProps,
} from "@assistant-ui/react";
import { createContext, useContext, useMemo, useState } from "react";
import type { ConnectorRequest, Message, MessageRef } from "../../src/types.ts";
import { agentUrl, post, prHref } from "./api.ts";

/** A chat item: a message, or the start of a chapter. */
type Item = { kind: "msg"; m: Message } | { kind: "chapter"; title: string; key: string };

export const chapterId = (title: string) => `chapter-${title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;

/** CHAT-8: a divider wherever the chapter changes. */
export function withChapters(messages: Message[]): Item[] {
  const out: Item[] = [];
  let cur: string | null = null;
  const seen = new Set<string>();
  for (const m of messages) {
    if (m.chapter && m.chapter !== cur) {
      cur = m.chapter;
      // A chapter seen before (the owner asked for changes) gets its own divider, numbered.
      let title = m.chapter;
      for (let n = 2; seen.has(title); n++) title = `${m.chapter} (${n})`;
      seen.add(title);
      out.push({ kind: "chapter", title, key: `c-${m.id}` });
    }
    out.push({ kind: "msg", m });
  }
  return out;
}

function convert(it: Item): ThreadMessageLike {
  if (it.kind === "chapter") return { id: it.key, role: "system", content: [{ type: "text", text: it.title }] };
  const m = it.m;
  return {
    id: String(m.id),
    role: m.role,
    createdAt: new Date(m.at),
    content: [
      ...(m.text ? [{ type: "text" as const, text: m.text }] : []),
      ...m.tools.map((t, i) => ({
        type: "tool-call" as const,
        toolCallId: t.id ?? `${m.id}-${i}`,
        toolName: t.name,
        argsText: t.input,
        result: t.output ?? undefined,
      })),
      ...(m.ref
        ? [{ type: "tool-call" as const, toolCallId: `${m.id}-ref`, toolName: "__ref", argsText: JSON.stringify(m.ref), result: "" }]
        : []),
    ],
  };
}

const URL_RE = /(https?:\/\/[^\s)]+)/g;

function Text({ text }: TextMessagePartProps) {
  return (
    <div className="text">
      {text.split(URL_RE).map((p, i) =>
        i % 2 ? (
          <a key={i} href={p} target="_blank" rel="noreferrer">
            {p}
          </a>
        ) : (
          p
        ),
      )}
    </div>
  );
}

function pretty(s: string): string {
  try {
    const v = JSON.parse(s) as Record<string, unknown>;
    if (v && typeof v === "object" && !Array.isArray(v)) {
      const keys = Object.keys(v);
      if (keys.length === 1) return String(v[keys[0]!]);
      return keys.map((k) => `${k}: ${typeof v[k] === "string" ? v[k] : JSON.stringify(v[k])}`).join("\n");
    }
  } catch {
    // Not JSON: show it as it is.
  }
  return s;
}

function oneLine(s: string): string {
  const l = pretty(s).split("\n")[0] ?? "";
  return l.length > 80 ? `${l.slice(0, 80)}…` : l;
}

/** CHAT-10: a tool call, folded, with what it answered. */
function Tool({ toolName, argsText, result }: ToolCallMessagePartProps) {
  if (toolName === "__ref") return <RefCard r={JSON.parse(argsText) as MessageRef} />;
  const out = typeof result === "string" ? result : result === undefined ? undefined : JSON.stringify(result);
  return (
    <details className="tool">
      <summary>
        <span className="tool-name">{toolName}</span> <span className="tool-arg">{oneLine(argsText)}</span>
        {out === undefined ? <span className="tool-wait"> …</span> : null}
      </summary>
      <pre className="tool-in">{pretty(argsText)}</pre>
      {out !== undefined ? <pre className="tool-out">{out || "(no output)"}</pre> : null}
    </details>
  );
}

/** CHAT-9: a link from the delegator's chat to a sub-agent's chat or a pull request. */
const Requests = createContext<ConnectorRequest[]>([]);

/** DEL-25: a connector request, with Allow and Deny while it waits. */
function RequestCard({ r }: { r: MessageRef }) {
  const q = useContext(Requests).find((x) => String(x.id) === r.id);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const answer = async (what: "allow" | "deny") => {
    setBusy(true);
    setErr(null);
    try {
      await post(`/api/request/${r.id}/${what}`);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className={`ref request ${q?.status ?? "pending"}`}>
      <span>🔌</span>
      <span className="ref-label">
        {r.label}
        {q?.writes.length ? <span className="writes"> · writes: {q.writes.join(", ")}</span> : null}
        <span className="muted"> · for every {q?.role ?? "agent"}</span>
      </span>
      {q?.status === "pending" || !q ? (
        <span className="req-actions">
          <button type="button" className="allow" disabled={busy} onClick={() => answer("allow")}>
            Allow
          </button>
          <button type="button" className="deny" disabled={busy} onClick={() => answer("deny")}>
            Deny
          </button>
        </span>
      ) : (
        <span className="ref-go">{q.status === "allowed" ? "✔ Allowed" : "✖ Denied"}</span>
      )}
      {err ? <span className="note">{err}</span> : null}
    </div>
  );
}

function RefCard({ r }: { r: MessageRef }) {
  if (r.kind === "request") return <RequestCard r={r} />;
  if (r.kind === "agent")
    return (
      <a className="ref agent" href={`#/${encodeURIComponent(r.id)}`}>
        <span>{r.label.startsWith("Verifier") ? "🔎" : r.label.startsWith("Investigator") ? "🔍" : "🛠"}</span>
        <span className="ref-label">{r.label}</span>
        <span className="ref-go">Open chat →</span>
      </a>
    );
  const local = r.id.startsWith("/pr/");
  return (
    <a className="ref pr" href={local ? prHref(r.id) : r.id} target={local ? undefined : "_blank"} rel="noreferrer">
      <span>⇄</span>
      <span className="ref-label">{r.label}</span>
      <span className="ref-go">{local ? "Open →" : "GitHub ↗"}</span>
    </a>
  );
}

const parts = { Text, tools: { Fallback: Tool } };

function ChapterText({ text }: TextMessagePartProps) {
  return (
    <div className="chapter" id={chapterId(text)}>
      <span>{text}</span>
    </div>
  );
}

function SystemMessage() {
  return (
    <MessagePrimitive.Root className="msg system">
      <MessagePrimitive.Parts components={{ Text: ChapterText }} />
    </MessagePrimitive.Root>
  );
}

function UserMessage({ sub, role }: { sub: boolean; role: string }) {
  return (
    <MessagePrimitive.Root className={`msg user${sub ? " prompt" : ""}`}>
      <div className="who">{sub ? `Towercab → ${role}` : "You"}</div>
      <MessagePrimitive.Parts components={parts} />
    </MessagePrimitive.Root>
  );
}

function AssistantMessage({ who }: { who: string }) {
  return (
    <MessagePrimitive.Root className="msg agent">
      <div className="who">{who}</div>
      <MessagePrimitive.Parts components={parts} />
    </MessagePrimitive.Root>
  );
}

/** CHAT-8: the chapters, to jump between. */
function Chapters({ items }: { items: Item[] }) {
  const list = items.filter((i): i is Extract<Item, { kind: "chapter" }> => i.kind === "chapter");
  if (list.length < 2) return null;
  return (
    <nav className="toc" aria-label="Chapters">
      {list.map((c) => (
        <button
          key={c.key}
          type="button"
          onClick={() => document.getElementById(chapterId(c.title))?.scrollIntoView({ behavior: "smooth", block: "start" })}
        >
          {c.title}
        </button>
      ))}
    </nav>
  );
}

export function Chat({
  id,
  messages,
  running,
  role,
  requests = [],
}: {
  id: string;
  messages: Message[];
  running: boolean;
  requests?: ConnectorRequest[];
  /** "delegator", "builder" or "verifier". */
  role: string;
}) {
  const readOnly = role !== "delegator";
  const items = useMemo(() => withChapters(messages), [messages]);
  const runtime = useExternalStoreRuntime<Item>({
    messages: items,
    convertMessage: convert,
    isRunning: running,
    isDisabled: readOnly,
    onNew: async (m: AppendMessage) => {
      const text = m.content.map((p) => (p.type === "text" ? p.text : "")).join("\n").trim();
      if (text) await post(`${agentUrl(id)}/message`, { text });
    },
  });
  const who = { delegator: "🧭 Delegator", builder: "🛠 Builder", verifier: "🔎 Verifier", investigator: "🔍 Investigator" }[role] ?? role;
  return (
    <Requests.Provider value={requests}>
    <AssistantRuntimeProvider runtime={runtime}>
      <ThreadPrimitive.Root className={`thread ${readOnly ? "sub" : "main-chat"}`}>
        <Chapters items={items} />
        <ThreadPrimitive.Viewport className="viewport">
          <ThreadPrimitive.Empty>
            <p className="empty">Nothing here yet.</p>
          </ThreadPrimitive.Empty>
          <ThreadPrimitive.Messages
            components={{
              UserMessage: () => <UserMessage sub={readOnly} role={role} />,
              AssistantMessage: () => <AssistantMessage who={who} />,
              SystemMessage,
            }}
          />
          {running ? <p className="typing">{who} is working…</p> : null}
        </ThreadPrimitive.Viewport>
        {readOnly ? (
          <p className="readonly">
            You are reading the {role}'s own session. It is read-only: talk to its delegator to steer it.
          </p>
        ) : (
          <ComposerPrimitive.Root className="composer">
            <ComposerPrimitive.Input className="input" placeholder="Write to the delegator… (start, approve, ask for changes, ask anything)" autoFocus />
            <ComposerPrimitive.Send className="send">Send</ComposerPrimitive.Send>
          </ComposerPrimitive.Root>
        )}
      </ThreadPrimitive.Root>
    </AssistantRuntimeProvider>
    </Requests.Provider>
  );
}
