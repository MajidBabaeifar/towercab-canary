// The card that says what an item needs from you and takes the answer on the spot (UI-11, UI-16):
// buttons for a decision, a reply box for a question. Used on the home page and on the item.

import { useState } from 'preact/hooks';
import { ago, api, go, type Attention, type Detail } from './api.ts';
import { Md, optionsIn } from './md.tsx';
import { Act, Fold, toast } from './parts.tsx';

const KIND_LABEL: Record<Attention['kind'], string> = {
  blocked: 'Blocked',
  prompt: 'Permission',
  approval: 'Approval',
  person: 'Decision',
  proposal: 'Proposal',
  held: 'Check',
  question: 'Question',
  ask: 'Question',
  interview: 'Interview',
  talk: 'Wants to talk',
  idle: 'Gone quiet',
  other: 'Needs you',
};

const focusOnce = (el: HTMLTextAreaElement | null) => {
  if (!el || el.dataset.f) return;
  el.dataset.f = '1';
  el.focus();
};

/** What you are deciding on: the last report, the last verdict and where to look closer. */
function Evidence({ d, home }: { d: Detail; home?: boolean }) {
  const verdict = d.steps
    .slice()
    .reverse()
    .flatMap((r) => Object.values(r.outputs).map((v) => ({ r, v: v as Record<string, unknown> | null })))
    .find((x) => x.v && typeof x.v === 'object' && typeof x.v.verdict === 'string');
  const lines = home ? 4 : 8;
  return (
    <div class="evidence">
      {d.summary && (
        <div class="ev">
          <span class="ev-k">What was done</span>
          <Fold lines={lines}>
            <Md text={d.summary} />
          </Fold>
        </div>
      )}
      {verdict?.v && (
        <div class="ev">
          <span class="ev-k">
            {verdict.r.stage_title} <span class={`badge ${verdict.v.verdict === 'pass' ? 'good' : 'bad'}`}>{String(verdict.v.verdict)}</span>
          </span>
          {typeof verdict.v.notes === 'string' && verdict.v.notes && (
            <Fold lines={lines}>
              <Md text={verdict.v.notes} />
            </Fold>
          )}
        </div>
      )}
      <div class="ev-links">
        {d.links.map((l) => (
          <a class="pill link-pill" href={l.url} target="_blank" rel="noreferrer">
            {l.label} ↗
          </a>
        ))}
        <a class="link" href={`#/${d.id}/changes`}>
          See the changes
        </a>
        {home && (
          <a class="link" href={`#/${d.id}`}>
            Open item
          </a>
        )}
      </div>
    </div>
  );
}

export function NeedsCard({ d, now, home, onDone }: { d: Detail; now: number; home?: boolean; onDone?: () => void }) {
  const a = d.attention;
  const [text, setText] = useState('');
  const [pending, setPending] = useState<string | null>(null);
  const [err, setErr] = useState('');
  if (!a) return null;
  const options = a.reply ? optionsIn(a.why) : [];
  const deciding = ['approval', 'person', 'held', 'proposal'].includes(a.kind);
  const done = () => {
    setText('');
    setPending(null);
    onDone?.();
  };
  const decide = async (choice: string, comment?: string) => {
    await api('POST', `/api/items/${d.id}/decide`, { decision: a.decision, choice, comment: comment || undefined, rev: d.rev });
    toast(`${a.choices.find((c) => c.id === choice)?.label ?? choice}: ${d.title}`);
    done();
  };
  const reply = async () => {
    setErr('');
    try {
      if (a.kind === 'question') await api('POST', `/api/items/${d.id}/answer`, { decision: a.decision, text });
      else if (a.session) await api('POST', `/api/sessions/${a.session}/tell`, { text });
      else await api('POST', `/api/items/${d.id}/answer`, { text });
      toast(`Reply sent to ${a.who}`);
      done();
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  const terminal = a.session ? `/${d.id}/agents/${a.session}` : `/${d.id}/agents`;
  const onKey = (e: KeyboardEvent, send: () => void) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      send();
    }
  };
  return (
    <section class={`needs ${a.kind}`} aria-label={`${d.id} needs you`}>
      <header>
        <span class="tag">{KIND_LABEL[a.kind]}</span>
        {home ? (
          <a class="needs-item" href={`#/${d.id}`}>
            <span class="key">{d.key ?? d.id}</span> {d.title}
          </a>
        ) : (
          !deciding && <span class="muted">from {a.who}</span>
        )}
        <span class="spacer" />
        <span class="muted">{ago(d.section_since, now)}</span>
      </header>
      <h3>{a.what}</h3>
      {home && !deciding && a.kind !== 'other' && a.kind !== 'blocked' && <div class="muted needs-from">from {a.who} · {d.stage_title}</div>}
      {a.why && (
        <Fold lines={home ? 12 : 18}>
          <Md text={a.why} />
        </Fold>
      )}
      {deciding && <Evidence d={d} home={home} />}

      {a.choices.length > 0 && !pending && (
        <div class="needs-actions">
          {a.choices.map((c) => (
            <Act class={c.primary ? 'primary' : ''} onAct={() => (a.comment_for.includes(c.id) ? setPending(c.id) : decide(c.id))}>
              {c.label}
            </Act>
          ))}
          <button class="link" onClick={() => setPending('')}>
            Add a note…
          </button>
        </div>
      )}
      {a.choices.length > 0 && pending !== null && (
        <div class="needs-reply">
          <textarea
            ref={focusOnce}
            rows={3}
            value={text}
            placeholder={pending ? `What should change? This goes to the agent with "${a.choices.find((c) => c.id === pending)?.label ?? pending}".` : 'A note to go with your decision'}
            onInput={(e) => setText((e.target as HTMLTextAreaElement).value)}
            onKeyDown={(e) => pending && text.trim() && onKey(e, () => void decide(pending, text))}
          />
          <div class="needs-actions">
            {(pending ? a.choices.filter((c) => c.id === pending) : a.choices).map((c) => (
              <Act class={c.primary || pending ? 'primary' : ''} disabled={a.comment_for.includes(c.id) && !text.trim()} onAct={() => decide(c.id, text)}>
                {c.label}
              </Act>
            ))}
            <button class="link" onClick={() => setPending(null)}>
              Back
            </button>
          </div>
        </div>
      )}

      {a.reply && (
        <div class="needs-reply">
          {options.length > 0 && (
            <div class="chips">
              {options.map((o) => (
                <button class="chip" onClick={() => setText(text ? `${text.trimEnd()}\n${o.key}. ${o.label}` : `${o.key}. ${o.label}`)} title="Put this option in your reply">
                  <b>{o.key}</b> {o.label}
                </button>
              ))}
            </div>
          )}
          <textarea rows={options.length ? 2 : 3} value={text} placeholder={`Reply to ${a.who}…`} onInput={(e) => setText((e.target as HTMLTextAreaElement).value)} onKeyDown={(e) => text.trim() && onKey(e, () => void reply())} />
          <div class="needs-actions">
            <button class="primary" disabled={!text.trim()} onClick={() => void reply()}>
              Send reply
            </button>
            <span class="muted hint">Ctrl+Enter</span>
            {a.kind === 'idle' && (
              <Act onAct={() => api('POST', `/api/sessions/${a.session}/tell`, { text: 'Please carry on from where you stopped, and finish the step.' }).then(() => { toast(`Told ${a.who} to carry on`); done(); })}>Tell it to carry on</Act>
            )}
            <span class="spacer" />
            <a class="link" href={`#${terminal}`}>
              Open its terminal
            </a>
          </div>
          {err && <div class="act-err" role="alert">{err}</div>}
        </div>
      )}

      {a.kind === 'prompt' && (
        <div class="needs-actions">
          <a class="btn primary" href={`#${terminal}`}>
            Answer in its terminal
          </a>
          <span class="muted hint">Permission prompts are only ever answered by you.</span>
        </div>
      )}
      {a.kind === 'interview' && (
        <div class="needs-actions">
          <a class="btn primary" href={`#${terminal}`}>
            Open the conversation
          </a>
        </div>
      )}
      {a.kind === 'blocked' && (
        <div class="needs-actions">
          <Act class="primary" onAct={() => api('POST', `/api/items/${d.id}/op`, { action: 'resume', args: [], reason: 'try again from the app', rev: d.rev }).then(() => { toast(`Trying again: ${d.title}`); done(); })}>
            Try again
          </Act>
          <a class="link" href={`#/${d.id}/history`}>
            See what happened
          </a>
        </div>
      )}
      {a.kind === 'other' && home && (
        <div class="needs-actions">
          <button onClick={() => go(`/${d.id}`)}>Open item</button>
        </div>
      )}
    </section>
  );
}
