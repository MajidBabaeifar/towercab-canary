// CHAT-3: the chat, on assistant-ui's primitives. The owner writes only to babysitters; sub-agents are read-only.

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
import type { Message } from "../../src/types.ts";
import { agentUrl, post } from "./api.ts";

function convert(m: Message): ThreadMessageLike {
  return {
    id: String(m.id),
    role: m.role,
    createdAt: new Date(m.at),
    content: [
      ...(m.text ? [{ type: "text" as const, text: m.text }] : []),
      ...m.tools.map((t, i) => ({ type: "tool-call" as const, toolCallId: `${m.id}-${i}`, toolName: t.name, argsText: t.input, result: "" })),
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

function Tool({ toolName, argsText }: ToolCallMessagePartProps) {
  return (
    <details className="tool">
      <summary>⚙ {toolName}</summary>
      <pre>{argsText}</pre>
    </details>
  );
}

const parts = { Text, tools: { Fallback: Tool } };

function UserMessage({ sub }: { sub: boolean }) {
  return (
    <MessagePrimitive.Root className={`msg user${sub ? " prompt" : ""}`}>
      {sub ? <div className="who">Babysitter → agent</div> : null}
      <MessagePrimitive.Parts components={parts} />
    </MessagePrimitive.Root>
  );
}

function AssistantMessage() {
  return (
    <MessagePrimitive.Root className="msg agent">
      <MessagePrimitive.Parts components={parts} />
    </MessagePrimitive.Root>
  );
}

export function Chat({ id, messages, running, readOnly }: { id: string; messages: Message[]; running: boolean; readOnly: boolean }) {
  const runtime = useExternalStoreRuntime<Message>({
    messages,
    convertMessage: convert,
    isRunning: running,
    isDisabled: readOnly,
    onNew: async (m: AppendMessage) => {
      const text = m.content.map((p) => (p.type === "text" ? p.text : "")).join("\n").trim();
      if (text) await post(`${agentUrl(id)}/message`, { text });
    },
  });
  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <ThreadPrimitive.Root className="thread">
        <ThreadPrimitive.Viewport className="viewport">
          <ThreadPrimitive.Empty>
            <p className="empty">Nothing here yet.</p>
          </ThreadPrimitive.Empty>
          <ThreadPrimitive.Messages
            components={{ UserMessage: () => <UserMessage sub={readOnly} />, AssistantMessage }}
          />
          {running ? <p className="typing">🤖 working…</p> : null}
        </ThreadPrimitive.Viewport>
        {readOnly ? (
          <p className="readonly">You follow this agent here; talk to its babysitter to steer it.</p>
        ) : (
          <ComposerPrimitive.Root className="composer">
            <ComposerPrimitive.Input className="input" placeholder="Write to the babysitter… (approve, ask for changes, ask anything)" autoFocus />
            <ComposerPrimitive.Send className="send">Send</ComposerPrimitive.Send>
          </ComposerPrimitive.Root>
        )}
      </ThreadPrimitive.Root>
    </AssistantRuntimeProvider>
  );
}
