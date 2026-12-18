// The tcb page (UI-1..UI-9): items by section on the left; on the right the item's identity, a
// decision card when it is your move, session tabs (Outputs, the coordinator's real terminal, step
// agents and scripts) and the chosen view.

import { render } from 'preact';
import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import './style.css';

type Progress = { phase: string; state: 'done' | 'current' | 'todo'; gate: boolean };
type Row = {
  id: number;
  key: string;
  ext_key: string | null;
  title: string;
  name: string;
  status: string;
  stage: string;
  stage_title: string | null;
  visit: number;
  max_visits: number | 'unbounded';
  entered_at: number;
  section: string;
  reason: string;
  progress: Progress[];
  rev: number;
  old: boolean;
};
type SessionView = {
  id: string;
  role: string;
  name: string;
  state: string;
  glyph: 'working' | 'needs_you' | 'idle' | 'done' | 'asleep' | 'crashed';
  live: boolean;
  adapter: string | null;
  actor: string | null;
  permissions: string | null;
  interactive: boolean;
  step_run: number | null;
  started_at: number;
  ended_at: number | null;
  exit_code: number | null;
};
type State = {
  workflow: { name: string; version: number; levels: string[]; level_notes: Record<string, string> } | null;
  invalid: string[] | null;
  stale: string | null;
  sections: { id: string; title: string; items: Row[] }[];
  your_move: number;
  counts: { working: number };
};
type Open = { id: number; kind: string; ref: string; prompt: string | null; choices: string[]; labels: Record<string, string>; comment: unknown; relayed: boolean; from: string | null };
type StepView = {
  id: number;
  stage: string;
  stage_title: string;
  entry: number;
  visit: number;
  step: string;
  actor: string | null;
  kind: string | null;
  attempt: number;
  status: string;
  outcome: string | null;
  error: string | null;
  outputs: Record<string, unknown>;
  session: string | null;
  started_at: number;
  ended_at: number | null;
};
type Detail = {
  id: string;
  key: string | null;
  title: string;
  name: string;
  status: string;
  autonomy: string;
  route_title: string;
  stage: string;
  stage_title: string;
  stage_description: string | null;
  visit: number;
  max_visits: number | 'unbounded';
  section: string;
  reason: string;
  rev: number;
  blocked_reason: string | null;
  ask: string | null;
  context: { from: string | null; fromTitle: string | null; outcome: string | null; reason: string; text: string | null; question: string | null };
  open: Open[];
  sessions: SessionView[];
  steps: StepView[];
  trail: { ts: number; stage: string; visit: number; reason: string }[];
};

async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  const r = await fetch(path, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = (await r.json().catch(() => ({}))) as { error?: string };
  if (!r.ok) throw new Error(data.error ?? `HTTP ${r.status}`);
  return data as T;
}

// ------------------------------------------------------------ one socket for the page
type Msg = { t: string; session?: string; data?: string; ro?: boolean; live?: boolean; error?: string; view?: SessionView };
const listeners = new Set<(m: Msg) => void>();
let socket: WebSocket | null = null;
const queue: string[] = [];
function connect() {
  socket = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
  socket.onopen = () => {
    while (queue.length) socket?.send(queue.shift() as string);
  };
  socket.onmessage = (e) => {
    const m = JSON.parse(e.data) as Msg;
    for (const l of listeners) l(m);
  };
  socket.onclose = () => setTimeout(connect, 1000);
}
function wsSend(m: unknown) {
  const s = JSON.stringify(m);
  if (socket?.readyState === 1) socket.send(s);
  else queue.push(s);
}

/** #/<item>, #/<item>/outputs, #/<item>/<session> (UI-7). */
function parseHash(): { item?: string; tab?: string } {
  const [, a, b] = location.hash.split('/');
  return a ? { item: decodeURIComponent(a), tab: b ? decodeURIComponent(b) : undefined } : {};
}

function age(ts: number, now: number): string {
  const s = Math.max(0, Math.round((now - ts) / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.round(s / 60)}m`;
  if (s < 86400) return `${Math.round(s / 3600)}h`;
  return `${Math.round(s / 86400)}d`;
}

const GLYPH: Record<string, string> = { needs_you: '●', working: '◐', idle: '○', waiting: '○', done: '✓', asleep: '☾', crashed: '✕', stopped: '–' };
function rowGlyph(r: Row): string {
  if (r.section === 'your_move') return 'needs_you';
  if (r.section === 'agent_working') return 'working';
  if (r.section === 'waiting') return 'waiting';
  return r.status === 'done' ? 'done' : 'stopped';
}
function G({ s, title }: { s: string; title?: string }) {
  return (
    <span class={`g ${s}`} title={title ?? s.replace('_', ' ')}>
      {GLYPH[s] ?? '·'}
    </span>
  );
}

const PERMISSION_NAMES: Record<string, string> = { read_only: 'read-only (no edits)', edit: 'accepts edits', auto: 'auto (no prompts)' };

function visitText(visit: number, max: number | 'unbounded'): string {
  if (visit <= 1) return '';
  return max === 'unbounded' ? ` ×${visit}` : ` ${visit}/${max}`;
}

// ------------------------------------------------------------ sidebar

function SidebarRow({ r, sel, now, onClick }: { r: Row; sel: boolean; now: number; onClick: () => void }) {
  return (
    <div class={`row ${sel ? 'sel' : ''}`} onClick={onClick} title={`${r.name}\n${r.stage_title ?? r.status}: ${r.reason}`}>
      <div class="l1">
        <G s={rowGlyph(r)} />
        <span class="key">{r.ext_key ?? r.key}</span>
        <span class="title">{r.title}</span>
        <span class="age">{age(r.section === 'done' ? r.entered_at : r.entered_at, now)}</span>
      </div>
      <div class="l2">
        {r.stage_title && (
          <span class="stage">
            {r.stage_title}
            {visitText(r.visit, r.max_visits)}
          </span>
        )}
        <span class="reason">{r.stage_title ? `· ${r.reason}` : r.reason}</span>
      </div>
      {r.progress.length > 0 && (
        <div class="strip">
          {r.progress.map((p) => (
            <div class={`seg ${p.state}`} title={`${p.phase}: ${p.state}`} />
          ))}
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------ terminal

function Term({ session, view }: { session: string; view?: SessionView }) {
  const ref = useRef<HTMLDivElement>(null);
  const [info, setInfo] = useState<{ live: boolean; ro: boolean; view?: SessionView }>({ live: true, ro: true, view });
  useEffect(() => {
    const term = new Terminal({
      fontSize: 13,
      fontFamily: "ui-monospace, 'JetBrains Mono', 'SF Mono', Menlo, Consolas, monospace",
      cursorBlink: true,
      theme: { background: '#0b0d10', foreground: '#dde3ec' },
      scrollback: 20000,
      allowProposedApi: true,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(ref.current as HTMLDivElement);
    const doFit = () => {
      try {
        fit.fit();
        wsSend({ t: 'resize', cols: term.cols, rows: term.rows });
      } catch {
        /* hidden */
      }
    };
    let ro = true;
    const onMsg = (m: Msg) => {
      if (m.session !== session) return;
      if (m.t === 'replay') {
        term.reset();
        term.write(m.data ?? '');
        ro = !!m.ro;
        setInfo({ live: !!m.live, ro, view: m.view });
      } else if (m.t === 'data') {
        term.write(m.data ?? '');
        setInfo((i) => (i.live ? i : { ...i, live: true }));
      } else if (m.t === 'exit') setInfo((i) => ({ ...i, live: false }));
    };
    listeners.add(onMsg);
    wsSend({ t: 'attach', session });
    const sub = term.onData((d) => {
      if (!ro) wsSend({ t: 'input', data: d });
    });
    const obs = new ResizeObserver(doFit);
    obs.observe(ref.current as HTMLDivElement);
    setTimeout(doFit, 50);
    term.focus();
    return () => {
      listeners.delete(onMsg);
      sub.dispose();
      obs.disconnect();
      wsSend({ t: 'detach' });
      term.dispose();
    };
  }, [session]);
  const v = info.view ?? view;
  const host = v?.role === 'coordinator';
  const wake = () => api('POST', `/api/sessions/${session}/send`, { text: '', submit: true }).catch(() => {});
  return (
    <div class="pane">
      <div class="chrome">
        <span>{v ? `${v.name} · ${v.adapter ?? v.role}${v.permissions ? ` · ${PERMISSION_NAMES[v.permissions] ?? v.permissions}` : ''}` : session}</span>
        {info.ro && <span>read-only replay</span>}
        <span class="spacer" />
        <span>{session}</span>
      </div>
      <div class="term" ref={ref} />
      {!info.live && v?.glyph === 'asleep' && (
        <div class="overlay">
          <G s="asleep" />
          <span>{host ? 'The coordinator is asleep. It wakes when you type, or now:' : 'This session is asleep.'}</span>
          <span class="spacer" />
          <button class="primary" onClick={wake}>
            Wake
          </button>
        </div>
      )}
      {!info.live && v?.glyph === 'crashed' && (
        <div class="overlay bad">
          <G s="crashed" />
          <span>
            {v.name} exited{v.exit_code !== null ? ` with code ${v.exit_code}` : ''}. tcb restarts a crashed coordinator up to 3 times.
          </span>
          <span class="spacer" />
          {host && <button onClick={wake}>Restart</button>}
        </div>
      )}
      {!info.live && v && !host && v.glyph !== 'crashed' && v.glyph !== 'asleep' && (
        <div class="overlay">
          <G s={v.exit_code ? 'crashed' : 'done'} />
          <span>Session ended{v.exit_code !== null ? ` (exit ${v.exit_code})` : ''}. This is its replay.</span>
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------ outputs (UI-8)

function Value({ v }: { v: unknown }) {
  if (v === null || v === undefined) return <span class="sub">—</span>;
  if (Array.isArray(v)) return <span>{v.map((x) => (typeof x === 'object' ? JSON.stringify(x) : String(x))).join(', ') || '—'}</span>;
  if (typeof v === 'object') return <span class="mono">{JSON.stringify(v)}</span>;
  return <span>{String(v)}</span>;
}

function Output({ name, value }: { name: string; value: unknown }) {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const o = value as Record<string, unknown>;
    const verdict = typeof o.verdict === 'string' ? o.verdict : null;
    const lead = (['summary', 'notes', 'question', 'message'] as const).find((k) => typeof o[k] === 'string' && o[k]);
    const rest = Object.entries(o).filter(([k]) => k !== 'verdict' && k !== lead);
    return (
      <div>
        {verdict && <span class={`pill ${verdict === 'pass' ? 'pass' : 'fail'}`}>{verdict.toUpperCase()}</span>}
        {lead && <div class="body">{String(o[lead])}</div>}
        {rest.length > 0 && (
          <table>
            {rest.map(([k, v]) => (
              <tr>
                <td>{k}</td>
                <td>
                  <Value v={v} />
                </td>
              </tr>
            ))}
          </table>
        )}
      </div>
    );
  }
  return (
    <table>
      <tr>
        <td>{name}</td>
        <td>
          <Value v={value} />
        </td>
      </tr>
    </table>
  );
}

function RunCard({ r, openSession }: { r: StepView; openSession: (s: string) => void }) {
  const [raw, setRaw] = useState(false);
  const dur = r.ended_at ? age(r.started_at, r.ended_at) : null;
  const pill = r.status === 'running' || r.status === 'queued' || r.status === 'waiting' ? 'run_' : r.status === 'failed' ? 'fail' : r.outcome && r.outcome !== 'pass' ? 'other' : 'pass';
  const label = r.status === 'passed' ? (r.outcome && r.outcome !== 'pass' ? r.outcome : 'done') : r.status;
  const outs = Object.entries(r.outputs).filter(([k]) => k !== 'outcome');
  return (
    <div class="run">
      <div class="top">
        <span class="name">{r.step}</span>
        <span class="sub">
          {r.actor ?? r.kind}
          {r.attempt > 1 ? ` · try ${r.attempt}` : ''}
          {dur ? ` · ${dur}` : ''}
        </span>
        <span class={`pill ${pill}`}>{label}</span>
        <span class="spacer" />
        {outs.length > 0 && (
          <button class="ghost" onClick={() => setRaw(!raw)}>
            {raw ? 'formatted' : 'raw JSON'}
          </button>
        )}
        {r.session && (
          <button class="ghost" onClick={() => openSession(r.session as string)}>
            Open terminal
          </button>
        )}
      </div>
      {raw ? <pre>{JSON.stringify(r.outputs, null, 2)}</pre> : outs.map(([k, v]) => <Output name={k} value={v} />)}
      {r.error && <div class="err">{r.error}</div>}
    </div>
  );
}

function DiffBlock({ item }: { item: string }) {
  const [stat, setStat] = useState<string | null>(null);
  const [full, setFull] = useState<string | null>(null);
  useEffect(() => {
    api<{ diff: string }>('GET', `/api/items/${item}/diff?stat=1`).then((d) => setStat(d.diff), () => setStat(''));
  }, [item]);
  if (!stat) return null;
  return (
    <div class="run">
      <div class="top">
        <span class="name">Changes in the workspace</span>
        <span class="sub">against the base branch</span>
        <span class="spacer" />
        <button class="ghost" onClick={() => (full ? setFull(null) : api<{ diff: string }>('GET', `/api/items/${item}/diff`).then((d) => setFull(d.diff)))}>
          {full ? 'hide diff' : 'show diff'}
        </button>
      </div>
      <pre>
        {(full ?? stat).split('\n').map((l) => (
          <div class={l.startsWith('+') && !l.startsWith('+++') ? 'diff-add' : l.startsWith('-') && !l.startsWith('---') ? 'diff-del' : l.startsWith('@@') ? 'diff-hunk' : ''}>{l || ' '}</div>
        ))}
      </pre>
    </div>
  );
}

function Outputs({ d, openSession }: { d: Detail; openSession: (s: string) => void }) {
  // group step runs by stage entry, newest first; the current entry and the one before it open
  const groups = useMemo(() => {
    const m = new Map<number, StepView[]>();
    for (const s of d.steps.filter((x) => x.status !== 'skipped' && x.status !== 'cancelled')) m.set(s.entry, [...(m.get(s.entry) ?? []), s]);
    return [...m.entries()].sort((a, b) => b[0] - a[0]);
  }, [d.steps]);
  const [openG, setOpenG] = useState<Record<number, boolean>>({});
  return (
    <div class="outputs">
      <DiffBlock item={d.id} />
      {groups.length === 0 && <div class="sub">No step has run yet.</div>}
      {groups.map(([entry, runs], i) => {
        const first = runs[0];
        const open = openG[entry] ?? i < 2;
        const failed = runs.some((r) => r.status === 'failed' || (r.outcome && !['pass', null].includes(r.outcome)));
        return (
          <div>
            <div class="visit-h" onClick={() => setOpenG({ ...openG, [entry]: !open })}>
              <span>{open ? '▾' : '▸'}</span>
              <span>
                {first.stage_title}
                {first.visit > 1 ? ` · visit ${first.visit}` : ''}
              </span>
              {!open && <span>{failed ? '· ended with a problem' : '· ok'}</span>}
            </div>
            {open && runs.slice().reverse().map((r) => <RunCard r={r} openSession={openSession} />)}
          </div>
        );
      })}
    </div>
  );
}

// ------------------------------------------------------------ decision card (UI-4)

function DecisionCard({ d, refresh, openSession }: { d: Detail; refresh: () => void; openSession: (s: string) => void }) {
  const [err, setErr] = useState('');
  const [commentFor, setCommentFor] = useState<{ dec: Open; choice: string } | null>(null);
  const [comment, setComment] = useState('');
  const [ask, setAsk] = useState('');
  const act = async (fn: () => Promise<unknown>) => {
    setErr('');
    try {
      await fn();
      refresh();
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  const decide = (dec: Open, choice: string, text?: string) => act(() => api('POST', `/api/items/${d.id}/decide`, { decision: dec.id, choice, comment: text ?? null, rev: d.rev }));
  const needsComment = (dec: Open, c: string) => dec.comment === 'required' || (typeof dec.comment === 'object' && dec.comment !== null && ((dec.comment as { required_if?: string[] }).required_if ?? []).includes(c));
  const pick = (dec: Open, c: string) => (needsComment(dec, c) ? (setCommentFor({ dec, choice: c }), setComment('')) : decide(dec, c));
  const coord = d.sessions.find((s) => s.role === 'coordinator');
  const sendAsk = () => coord && ask.trim() && act(() => api('POST', `/api/sessions/${coord.id}/send`, { text: ask }).then(() => setAsk('')));

  const approval = d.open.find((o) => o.kind === 'approval');
  const person = d.open.find((o) => o.kind === 'person');
  const held = d.open.find((o) => o.kind === 'held' || o.kind === 'complete');
  const proposal = d.open.find((o) => o.kind === 'proposal');
  const question = d.open.find((o) => o.kind === 'question' && o.relayed);
  const waitP = d.open.find((o) => o.kind === 'wait' && o.choices.length);
  const blocked = d.status === 'blocked';
  if (d.section !== 'your_move' && !waitP) return null;

  let what = d.reason;
  let why: preact.ComponentChildren = null;
  let buttons: preact.ComponentChildren = null;
  const ctx = d.context;
  const whyLine = ctx.fromTitle ? (
    <>
      Came from <b>{ctx.fromTitle}</b> ({ctx.outcome}){ctx.text ? <>: {ctx.text}</> : null}
    </>
  ) : ctx.reason ? (
    <>{ctx.reason}</>
  ) : null;
  const choiceButtons = (dec: Open, primary?: string) =>
    dec.choices.map((c) => (
      <button class={c === primary ? 'primary' : ''} onClick={() => pick(dec, c)}>
        {dec.labels[c] ?? c}
        {needsComment(dec, c) ? '…' : ''}
      </button>
    ));
  const waiting = d.sessions.find((s) => s.glyph === 'needs_you');
  if (waiting && !blocked) {
    what = `${waiting.role === 'coordinator' ? 'The coordinator' : waiting.name} waits for you in its terminal`;
    why = d.reason;
    buttons = (
      <button class="primary" onClick={() => openSession(waiting.id)}>
        Open its terminal
      </button>
    );
  } else if (blocked) {
    what = 'Blocked';
    why = d.blocked_reason;
    buttons = (
      <button class="primary" onClick={() => act(() => api('POST', `/api/items/${d.id}/op`, { action: 'resume', reason: 'resumed from the page', rev: d.rev }))}>
        Resume
      </button>
    );
  } else if (approval) {
    what = `${d.stage_title}: approve?`;
    why = approval.prompt ?? whyLine;
    buttons = choiceButtons(approval, 'approve');
  } else if (person) {
    what = `${d.stage_title}: where next?`;
    why = whyLine ?? person.prompt;
    buttons = choiceButtons(person);
  } else if (proposal) {
    what = 'An agent proposes an action';
    why = proposal.prompt;
    buttons = (
      <>
        <button class="primary" onClick={() => decide(proposal, 'confirm')}>
          Confirm
        </button>
        <button onClick={() => decide(proposal, 'dismiss')}>Dismiss</button>
      </>
    );
  } else if (held) {
    what = held.kind === 'held' ? 'The agent finished while you were typing' : `${held.ref} is finished?`;
    why = held.prompt;
    buttons = (
      <button class="primary" onClick={() => decide(held, 'done')}>
        Done
      </button>
    );
  } else if (question) {
    what = `${question.ref} asks`;
    why = question.prompt;
    buttons = question.from ? (
      <button class="primary" onClick={() => openSession(question.from as string)}>
        Answer in its terminal
      </button>
    ) : null;
  } else if (d.ask) {
    what = 'The coordinator asks you';
    why = d.ask;
  } else if (waitP) {
    what = `${d.stage_title}: waiting`;
    why = 'You can settle this wait yourself:';
    buttons = choiceButtons(waitP);
  }
  return (
    <div class={`card ${blocked ? 'blocked' : ''}`}>
      <div class="ask">
        <span class="what">{what}</span>
      </div>
      {why && <div class="why">{why}</div>}
      {commentFor ? (
        <div class="comment">
          <input
            autoFocus
            value={comment}
            placeholder={`Why ${commentFor.choice}? The builder reads this.`}
            onInput={(e) => setComment((e.target as HTMLInputElement).value)}
            onKeyDown={(e) => e.key === 'Enter' && comment.trim() && decide(commentFor.dec, commentFor.choice, comment).then(() => setCommentFor(null))}
          />
          <button class="primary" disabled={!comment.trim()} onClick={() => decide(commentFor.dec, commentFor.choice, comment).then(() => setCommentFor(null))}>
            {commentFor.dec.labels[commentFor.choice] ?? commentFor.choice}
          </button>
          <button class="ghost" onClick={() => setCommentFor(null)}>
            Cancel
          </button>
        </div>
      ) : (
        <div class="actions">
          {buttons}
          {coord && (
            <div class="grow">
              <input value={ask} placeholder="Ask the coordinator…" onInput={(e) => setAsk((e.target as HTMLInputElement).value)} onKeyDown={(e) => e.key === 'Enter' && sendAsk()} />
            </div>
          )}
        </div>
      )}
      {err && <div class="error" style={{ padding: '6px 0 0' }}>{err}</div>}
    </div>
  );
}

// ------------------------------------------------------------ header (identity + actions menu)

function Header({ d, refresh, levels, notes }: { d: Detail; refresh: () => void; levels: string[]; notes: Record<string, string> }) {
  const [open, setOpen] = useState(false);
  const op = async (action: string, args: string[] = []) => {
    setOpen(false);
    const reason = prompt(`Reason for ${action}${args.length ? ` ${args.join(' ')}` : ''}:`);
    if (!reason) return;
    try {
      await api('POST', `/api/items/${d.id}/op`, { action, args, reason, rev: d.rev });
      refresh();
    } catch (e) {
      alert((e as Error).message);
    }
  };
  const ask = (q: string) => prompt(q)?.trim();
  const final = ['done', 'dropped', 'cancelled'].includes(d.status);
  return (
    <div class="header">
      <span class="key">{d.key ?? d.id}</span>
      <span class="title">{d.title}</span>
      <span class="meta">
        {d.route_title} · {final ? d.status : d.stage_title}
        {final ? '' : visitText(d.visit, d.max_visits)}
      </span>
      <span class="chip" title={notes[d.autonomy] ? `autonomy ${d.autonomy}: ${notes[d.autonomy]}` : 'autonomy'}>
        {d.autonomy}
      </span>
      <span class="spacer" />
      {!final && (
        <div class="menu">
          <button class="ghost" onClick={() => setOpen(!open)} title="Actions">
            ⋯
          </button>
          {open && (
            <div class="menu-list" onMouseLeave={() => setOpen(false)}>
              {d.status === 'blocked' && <button onClick={() => op('resume')}>Resume</button>}
              <button onClick={() => { const s = ask('Go to which stage?'); if (s) void op('goto', [s]); }}>Go to stage…</button>
              <button onClick={() => { const s = ask('Rerun which step of this stage?'); if (s) void op('rerun', [s]); }}>Rerun a step…</button>
              <button onClick={() => { const s = ask(`Autonomy level:\n${levels.map((l) => `${l}${notes[l] ? ` — ${notes[l]}` : ''}`).join('\n')}`); if (s) void op('set_autonomy', [s]); }}>Set autonomy…</button>
              <button onClick={() => op('escalate')}>Escalate next approval</button>
              <button onClick={() => { const s = ask('Note:'); if (s) void op('note', [s]); }}>Add a note…</button>
              <button onClick={() => op('cancel')}>Cancel item</button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------ app

function App() {
  const [state, setState] = useState<State | null>(null);
  const [route, setRoute] = useState(parseHash());
  const [detail, setDetail] = useState<Detail | null>(null);
  const [width, setWidth] = useState(Number(localStorage.getItem('tcb.sidebar') ?? 360));
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({ done: true });
  const [showOlder, setShowOlder] = useState(false);
  const [line, setLine] = useState('');
  const [createErr, setCreateErr] = useState('');
  const [now, setNow] = useState(Date.now());

  const load = useCallback(async () => {
    const s = await api<State>('GET', '/api/state').catch(() => null);
    if (s) setState(s);
    const r = parseHash();
    if (r.item) setDetail(await api<Detail>('GET', `/api/items/${r.item}`).catch(() => null));
    else setDetail(null);
  }, []);

  useEffect(() => {
    connect();
    const onMsg = (m: Msg) => {
      if (m.t === 'changed') void load();
    };
    listeners.add(onMsg);
    const onHash = () => {
      setRoute(parseHash());
      void load();
    };
    addEventListener('hashchange', onHash);
    const tick = setInterval(() => setNow(Date.now()), 15000);
    void load();
    return () => {
      listeners.delete(onMsg);
      removeEventListener('hashchange', onHash);
      clearInterval(tick);
    };
  }, [load]);

  useEffect(() => {
    document.title = state?.your_move ? `(${state.your_move}) tcb` : 'tcb';
  }, [state?.your_move]);

  // a system notification when an item newly needs you (UI-10)
  const seen = useRef<Set<string> | null>(null);
  useEffect(() => {
    const ym = state?.sections.find((s) => s.id === 'your_move')?.items ?? [];
    const keys = new Set(ym.map((r) => r.key));
    const prev = seen.current;
    seen.current = keys;
    if (!prev || typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
    for (const r of ym) {
      if (prev.has(r.key)) continue;
      const n = new Notification(`${r.ext_key ?? r.key} needs you`, { body: `${r.title}: ${r.reason}`, tag: r.key });
      n.onclick = () => {
        focus();
        go(`/${r.key}`);
      };
    }
  }, [state]);

  // items cancelled or dropped over a day ago stay out of the way until asked for (CLI-13)
  const shown = useCallback((s: State['sections'][number]) => (showOlder ? s.items : s.items.filter((r) => !r.old)), [showOlder]);
  const rows = useMemo(() => (state?.sections ?? []).flatMap((s) => (collapsed[s.id] ? [] : shown(s))), [state, collapsed, shown]);
  const go = (h: string) => {
    location.hash = h;
  };

  // session tabs: Outputs, coordinator, then the latest session of each step / helper / check
  const tabs = useMemo(() => {
    if (!detail) return [] as SessionView[];
    // agents get tabs; scripts, checks and polls open from Outputs (or by deep link)
    const latest = new Map<string, SessionView>();
    for (const s of detail.sessions) if (s.role === 'step' || s.role === 'helper' || (s.id === route.tab && s.role !== 'coordinator')) latest.set(s.name, s);
    const coord = detail.sessions.filter((s) => s.role === 'coordinator');
    const others = [...latest.values()].sort((a, b) => b.started_at - a.started_at);
    return [...coord, ...others];
  }, [detail, route.tab]);
  const decisionOpen = !!detail && detail.section === 'your_move' && detail.open.some((o) => ['approval', 'person'].includes(o.kind));
  const tab = route.tab ?? (decisionOpen ? 'outputs' : (tabs.find((t) => t.role === 'coordinator')?.id ?? 'outputs'));
  const openSession = (s: string) => detail && go(`/${detail.id}/${s}`);

  // keyboard shortcuts (UI-6)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.ctrlKey || !e.shiftKey) return;
      const idx = rows.findIndex((r) => r.key === route.item);
      const k = e.key.toLowerCase();
      let handled = true;
      if (k === 'y') {
        const ym = state?.sections.find((s) => s.id === 'your_move')?.items ?? [];
        const at = ym.findIndex((x) => x.key === route.item);
        const next = ym[at + 1] ?? ym[0];
        if (next) go(`/${next.key}`);
      } else if (e.key === 'ArrowDown') rows[idx + 1] && go(`/${rows[idx + 1].key}`);
      else if (e.key === 'ArrowUp') rows[Math.max(0, idx - 1)] && go(`/${rows[Math.max(0, idx - 1)].key}`);
      else if (k === 'o' && detail) go(`/${detail.id}/outputs`);
      else if (/^Digit[0-9]$/.test(e.code) && detail) {
        const n = Number(e.code.slice(5));
        const t = n === 0 ? tabs.find((x) => x.role === 'coordinator') : tabs.filter((x) => x.role !== 'coordinator')[n - 1];
        if (t) go(`/${detail.id}/${t.id}`);
      } else handled = false;
      if (handled) e.preventDefault();
    };
    addEventListener('keydown', onKey, true);
    return () => removeEventListener('keydown', onKey, true);
  }, [rows, route, state, detail, tabs]);

  const startResize = (e: MouseEvent) => {
    const x0 = e.clientX;
    const w0 = width;
    let w = w0;
    const move = (m: MouseEvent) => {
      w = Math.max(240, Math.min(innerWidth * 0.7, w0 + m.clientX - x0));
      setWidth(w);
    };
    const up = () => {
      removeEventListener('mousemove', move);
      removeEventListener('mouseup', up);
      localStorage.setItem('tcb.sidebar', String(w));
    };
    addEventListener('mousemove', move);
    addEventListener('mouseup', up);
  };

  const create = async (e: Event) => {
    e.preventDefault();
    setCreateErr('');
    try {
      const d = await api<Detail>('POST', '/api/items', { line });
      setLine('');
      go(`/${d.id}`);
    } catch (err) {
      setCreateErr((err as Error).message);
    }
  };

  const tabView = tabs.find((t) => t.id === tab) ?? detail?.sessions.find((t) => t.id === tab);
  return (
    <div class="app">
      <div class="body">
        <div class="sidebar" style={{ width: `${width}px` }}>
          {state?.invalid && <div class="banner">Workflow invalid; still running the last valid version. Fix it, then tcb reload:{'\n'}{state.invalid.slice(0, 6).join('\n')}</div>}
          {state?.stale && <div class="notice">{state.stale}</div>}
          <div class="list">
            <div class="flow-row">{state?.workflow ? `${state.workflow.name} · v${state.workflow.version}` : 'no workflow loaded'}</div>
            {state?.sections.map((s) => {
              const older = s.items.filter((r) => r.old).length;
              return (
                <div>
                  <div class="section-title" onClick={() => setCollapsed({ ...collapsed, [s.id]: !collapsed[s.id] })}>
                    <span>
                      {collapsed[s.id] ? '▸' : '▾'} {s.title}
                    </span>
                    <span>{shown(s).length}</span>
                  </div>
                  {!collapsed[s.id] && shown(s).map((r) => <SidebarRow r={r} sel={route.item === r.key} now={now} onClick={() => go(`/${r.key}`)} />)}
                  {!collapsed[s.id] && older > 0 && (
                    <div class="show-older" onClick={() => setShowOlder(!showOlder)}>
                      {showOlder ? 'hide older' : `show older (${older})`}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
          {createErr && <div class="error">{createErr}</div>}
          <form class="create" onSubmit={create}>
            <input value={line} onInput={(e) => setLine((e.target as HTMLInputElement).value)} placeholder="+ new item: a2 PBE-65 orders paging" />
          </form>
        </div>
        <div class="resizer" onMouseDown={startResize} />
        <div class="main">
          {detail ? (
            <>
              <Header d={detail} refresh={() => void load()} levels={state?.workflow?.levels ?? []} notes={state?.workflow?.level_notes ?? {}} />
              <DecisionCard d={detail} refresh={() => void load()} openSession={openSession} />
              <div class="tabs">
                <div class={`tab ${tab === 'outputs' ? 'sel' : ''}`} onClick={() => go(`/${detail.id}/outputs`)}>
                  Outputs
                </div>
                {tabs.map((t) => (
                  <div class={`tab ${tab === t.id ? 'sel' : ''}`} onClick={() => go(`/${detail.id}/${t.id}`)} title={`${t.role} · ${t.id}`}>
                    <G s={t.glyph} />
                    {t.name}
                    {t.role === 'check' || t.role === 'wait' || t.role === 'script' ? <span class="n">{t.role}</span> : null}
                  </div>
                ))}
              </div>
              {tab === 'outputs' ? <Outputs d={detail} openSession={openSession} /> : <Term key={tab} session={tab} view={tabView} />}
            </>
          ) : (
            <div class="empty">
              <div>
                <div class="big">{state?.your_move ? `${state.your_move} item${state.your_move > 1 ? 's' : ''} need you.` : 'Nothing needs you.'}</div>
                <div>
                  {state?.counts.working ?? 0} agent{state?.counts.working === 1 ? '' : 's'} working. Press Ctrl+Shift+Y for the next item waiting on you.
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
      <div class="footer">
        <span>
          <kbd>Ctrl+Shift+Y</kbd> next waiting on you
        </span>
        <span>
          <kbd>Ctrl+Shift+↑↓</kbd> rows
        </span>
        <span>
          <kbd>Ctrl+Shift+O</kbd> outputs
        </span>
        <span>
          <kbd>Ctrl+Shift+0</kbd> coordinator · <kbd>1–9</kbd> sessions
        </span>
      </div>
    </div>
  );
}

render(<App />, document.getElementById('app') as HTMLElement);
