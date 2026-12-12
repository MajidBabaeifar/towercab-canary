// The wf page (UI-1..UI-7): sidebar of items by section, header with controls, live terminal.

import { render } from 'preact';
import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import './style.css';

type Progress = { phase: string; state: 'done' | 'current' | 'todo'; gate: boolean };
type Row = { id: number; key: string; name: string; status: string; stage: string; section: string; reason: string; progress: Progress[]; rev: number };
type State = {
  workflow: { name: string; version: number; levels: string[] } | null;
  invalid: string[] | null;
  global: { state: string } | null;
  sections: { id: string; title: string; items: Row[] }[];
  your_move: number;
};
type Open = { id: number; kind: string; ref: string; prompt: string | null; choices: string[] };
type Detail = {
  id: string;
  name: string;
  status: string;
  section: string;
  reason: string;
  rev: number;
  stage: string;
  open: Open[];
  sessions: { id: string; role: string; name: string; state: string }[];
};

async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  const r = await fetch(path, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = (await r.json().catch(() => ({}))) as { error?: string };
  if (!r.ok) throw new Error(data.error ?? `HTTP ${r.status}`);
  return data as T;
}

// one socket for the page
type Msg = { t: string; session?: string; data?: string; ro?: boolean; live?: boolean; error?: string };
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

/** Route from the hash: #/<item>, #/<item>/<child>, #/global (UI-7). */
function parseHash(): { item?: string; child?: string; global?: boolean } {
  const [, a, b] = location.hash.split('/');
  if (a === 'global') return { global: true };
  return a ? { item: decodeURIComponent(a), child: b ? decodeURIComponent(b) : undefined } : {};
}

function Bar({ p }: { p: Progress[] }) {
  return (
    <div class="bar">
      {p.map((s) => (
        <div class={`seg ${s.state} ${s.gate ? 'gate' : ''}`} title={`${s.phase} (${s.state})`} />
      ))}
    </div>
  );
}

function Term({ session, onRo }: { session: string; onRo: (ro: boolean) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const term = new Terminal({ fontSize: 13, convertEol: false, cursorBlink: true, theme: { background: '#0b0d10' }, scrollback: 10000 });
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
        onRo(ro);
        if (!m.live) term.write('\r\n\x1b[2m[wf] not running; typing wakes a hibernated agent\x1b[0m\r\n');
      } else if (m.t === 'data') term.write(m.data ?? '');
      else if (m.t === 'exit') term.write('\r\n\x1b[2m[wf] session ended\x1b[0m\r\n');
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
  return <div class="term" ref={ref} />;
}

function Header({ detail, session, setChild, refresh }: { detail: Detail; session?: string; setChild: (c: string) => void; refresh: () => void }) {
  const [err, setErr] = useState('');
  const act = async (fn: () => Promise<unknown>) => {
    setErr('');
    try {
      await fn();
      refresh();
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  const decide = (d: Open, choice: string, needComment = false) =>
    act(async () => {
      const comment = needComment || (choice !== 'approve' && d.kind === 'approval') ? prompt(`Comment for '${choice}'`) : null;
      if (needComment && !comment) return;
      await api('POST', `/api/items/${detail.id}/decide`, { decision: d.id, choice, comment, rev: detail.rev });
    });
  const yourMove = detail.section === 'your_move';
  const approval = detail.open.find((o) => o.kind === 'approval');
  const person = detail.open.find((o) => o.kind === 'person' || (o.kind === 'wait' && o.choices.length));
  const held = detail.open.find((o) => o.kind === 'held' || o.kind === 'complete');
  const proposal = detail.open.find((o) => o.kind === 'proposal');
  const children = detail.sessions.filter((s) => s.role !== 'coordinator');
  return (
    <div class="header">
      <span class="title">{detail.name}</span>
      {yourMove ? <span class="reason">{detail.reason}</span> : <span class="spacer" />}
      {err && <span style={{ color: 'var(--bad)' }}>{err}</span>}
      {approval && (
        <>
          <button class="primary" onClick={() => decide(approval, 'approve')}>
            Approve
          </button>
          {approval.choices.includes('rework') && (
            <button onClick={() => decide(approval, 'rework', true)}>Rework…</button>
          )}
          {approval.choices.filter((c) => c !== 'approve' && c !== 'rework').length > 0 && (
            <select value="" onChange={(e) => decide(approval, (e.target as HTMLSelectElement).value)}>
              <option value="">More…</option>
              {approval.choices.filter((c) => c !== 'approve' && c !== 'rework').map((c) => (
                <option value={c}>{c}</option>
              ))}
            </select>
          )}
        </>
      )}
      {person && (
        <select value="" onChange={(e) => decide(person, (e.target as HTMLSelectElement).value)}>
          <option value="">Decide…</option>
          {person.choices.map((c) => (
            <option value={c}>{c}</option>
          ))}
        </select>
      )}
      {held && (
        <button class="primary" onClick={() => decide(held, 'done')}>
          Done
        </button>
      )}
      {proposal && (
        <>
          <span class="ro">{proposal.prompt}</span>
          <button class="primary" onClick={() => decide(proposal, 'confirm')}>
            Confirm
          </button>
          <button onClick={() => decide(proposal, 'dismiss')}>Dismiss</button>
        </>
      )}
      {detail.status === 'blocked' && (
        <button onClick={() => act(() => api('POST', `/api/items/${detail.id}/op`, { action: 'resume', reason: 'resumed from the UI', rev: detail.rev }))}>Resume</button>
      )}
      {children.length > 0 && (
        <select value={session ?? ''} onChange={(e) => setChild((e.target as HTMLSelectElement).value)} title="Session">
          <option value="">coordinator</option>
          {children.map((s) => (
            <option value={s.id}>
              {s.name} ({s.state})
            </option>
          ))}
        </select>
      )}
    </div>
  );
}

function App() {
  const [state, setState] = useState<State | null>(null);
  const [route, setRoute] = useState(parseHash());
  const [detail, setDetail] = useState<Detail | null>(null);
  const [width, setWidth] = useState(Number(localStorage.getItem('wf.sidebar') ?? 340));
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({ done: true });
  const [line, setLine] = useState('');
  const [createErr, setCreateErr] = useState('');
  const [ro, setRo] = useState(false);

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
    void load();
    return () => {
      listeners.delete(onMsg);
      removeEventListener('hashchange', onHash);
    };
  }, [load]);

  useEffect(() => {
    document.title = state?.your_move ? `(${state.your_move}) wf` : 'wf';
  }, [state?.your_move]);

  const rows = useMemo(() => (state?.sections ?? []).flatMap((s) => (collapsed[s.id] ? [] : s.items)), [state, collapsed]);
  const go = (h: string) => {
    location.hash = h;
  };

  // keyboard shortcuts (UI-6)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.ctrlKey || !e.shiftKey) return;
      const idx = rows.findIndex((r) => r.key === route.item);
      const k = e.key;
      let handled = true;
      if (k === 'Y' || k === 'y') {
        const ym = state?.sections.find((s) => s.id === 'your_move')?.items ?? [];
        const next = ym.find((r, i) => i > ym.findIndex((x) => x.key === route.item)) ?? ym[0];
        if (next) go(`/${next.key}`);
      } else if (k === 'ArrowDown') rows[idx + 1] && go(`/${rows[idx + 1].key}`);
      else if (k === 'ArrowUp') rows[idx - 1] && go(`/${rows[Math.max(0, idx - 1)].key}`);
      else if (k === 'G' || k === 'g') go('/global');
      else if (/^(Digit)?[0-9]$/.test(e.code.replace('Digit', '')) || /^Digit[0-9]$/.test(e.code)) {
        const n = Number(e.code.replace('Digit', ''));
        if (route.item && detail) {
          if (n === 0) go(`/${route.item}`);
          else {
            const ch = detail.sessions.filter((s) => s.role !== 'coordinator')[n - 1];
            if (ch) go(`/${route.item}/${ch.id}`);
          }
        }
      } else handled = false;
      if (handled) e.preventDefault();
    };
    addEventListener('keydown', onKey, true);
    return () => removeEventListener('keydown', onKey, true);
  }, [rows, route, state, detail]);

  const startResize = (e: MouseEvent) => {
    const x0 = e.clientX;
    const w0 = width;
    const move = (m: MouseEvent) => setWidth(Math.max(220, Math.min(innerWidth * 0.7, w0 + m.clientX - x0)));
    const up = () => {
      removeEventListener('mousemove', move);
      removeEventListener('mouseup', up);
      localStorage.setItem('wf.sidebar', String(width));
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

  const session = route.global
    ? 'global'
    : route.item && detail
      ? (route.child ?? detail.sessions.find((s) => s.role === 'coordinator')?.id ?? detail.sessions.at(-1)?.id)
      : undefined;

  return (
    <div class="app">
      <div class="sidebar" style={{ width: `${width}px` }}>
        {state?.invalid && <div class="banner">Workflow invalid — fix it and run wf reload:{'\n'}{state.invalid.slice(0, 6).join('\n')}</div>}
        <div class="list">
          <div class={`row global-row ${route.global ? 'sel' : ''}`} onClick={() => go('/global')}>
            <div class="top">
              <span class="dot global" />
              <span class="name">Global agent{state?.workflow ? ` · ${state.workflow.name} v${state.workflow.version}` : ''}</span>
              <span class="ro">{state?.global?.state ?? 'off'}</span>
            </div>
          </div>
          {state?.sections.map((s) => (
            <div>
              <div class="section-title" onClick={() => setCollapsed({ ...collapsed, [s.id]: !collapsed[s.id] })}>
                <span>
                  {collapsed[s.id] ? '▸' : '▾'} {s.title}
                </span>
                <span>{s.items.length}</span>
              </div>
              {!collapsed[s.id] &&
                s.items.map((r) => (
                  <div class={`row ${route.item === r.key ? 'sel' : ''}`} onClick={() => go(`/${r.key}`)} title={`${r.key} · ${r.stage}`}>
                    <div class="top">
                      <span class={`dot ${r.section}`} />
                      <span class="name">{r.name}</span>
                    </div>
                    <Bar p={r.progress} />
                    <div class="reason">{r.reason}</div>
                  </div>
                ))}
            </div>
          ))}
        </div>
        {createErr && <div class="error">{createErr}</div>}
        <form class="create" onSubmit={create}>
          <input value={line} onInput={(e) => setLine((e.target as HTMLInputElement).value)} placeholder="+ a2 PBE-65 orders paging" />
        </form>
      </div>
      <div class="resizer" onMouseDown={startResize} />
      <div class="main">
        {route.global ? (
          <div class="header">
            <span class="title">Global agent</span>
            <span class="spacer" />
            {ro && <span class="ro">read-only</span>}
          </div>
        ) : detail ? (
          <Header detail={detail} session={route.child} setChild={(c) => go(c ? `/${detail.id}/${c}` : `/${detail.id}`)} refresh={() => void load()} />
        ) : null}
        {session ? <Term key={session} session={session} onRo={setRo} /> : <div class="empty">Pick an item, or press Ctrl+Shift+Y for the next one waiting on you.</div>}
      </div>
    </div>
  );
}

render(<App />, document.getElementById('app') as HTMLElement);
