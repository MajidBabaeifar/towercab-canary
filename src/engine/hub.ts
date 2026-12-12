// Coordinator, global agent, informs, hibernation, child questions, helpers, agent tools and the
// owner's-word rule (AGT-3..AGT-8).

import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { buildLaunch, promptPatterns, REMOTE_COMMANDS } from '../adapters.ts';
import type { AgentActor, AgentHostDef } from '../config/types.ts';
import { FINAL, type Decision, type Item, type SessionRow } from '../store.ts';
import type { CreateInput, Engine } from './engine.ts';
import { choiceLabels, entryContext, informLine, informText, stageTitle } from './explain.ts';
import { OpError, runOp, sectionOf, waitsForPerson, type OpAction } from './ops.ts';
import { loadSource, parseLine } from './sources.ts';

const IMPORTANT = ['blocked', 'gate_opened', 'child_question', 'talk_required', 'done'];
const OWN_INITIATIVE: OpAction[] = ['note', 'name', 'escalate', 'ask', 'ask_clear', 'rerun', 'set_autonomy'];
const MAX_HELPERS = 2;
const IDLE_MS = 1500;

export const TOOLS_BY_ROLE: Record<string, string[]> = {
  step: ['wf_context', 'wf_submit', 'wf_message', 'wf_ask'],
  coordinator: ['wf_context', 'wf_item', 'wf_op', 'wf_ask', 'wf_propose', 'wf_spawn', 'wf_message'],
  helper: ['wf_context', 'wf_item'],
  global: ['wf_item', 'wf_items', 'wf_op', 'wf_ask', 'wf_propose', 'wf_message', 'wf_create', 'wf_load', 'wf_reload'],
};

export const TOOL_DOCS: Record<string, { description: string; properties: Record<string, unknown>; required?: string[] }> = {
  wf_context: { description: 'Read the item, stage, step, inputs, required outputs and outcomes for this session.', properties: {} },
  wf_submit: {
    description: 'Finish the step: submit the declared outputs (JSON values) and, if the step has outcomes, one outcome.',
    properties: { outputs: { type: 'object' }, outcome: { type: 'string' } },
  },
  wf_message: { description: "Type a message into another session of this item ('coordinator', a step id or a session id).", properties: { to: { type: 'string' }, text: { type: 'string' } }, required: ['to', 'text'] },
  wf_ask: { description: 'Ask a question: a step agent asks the coordinator; the coordinator or global agent asks the owner.', properties: { question: { type: 'string' }, item: { type: 'string' } }, required: ['question'] },
  wf_item: { description: 'Read an item: route, stage, steps, open decisions, sessions, trail.', properties: { item: { type: 'string' } } },
  wf_items: { description: 'List items with section, stage and reason.', properties: { section: { type: 'string' } } },
  wf_op: {
    description:
      "Run an operator action on an item (resume, goto, rerun, start, force, set_autonomy, reroute, cancel, stop, note, ask, ask_clear, name, escalate, standing_order, standing_order_clear). Beyond read/note/rename/escalate/rerun-failed/lower-autonomy you must pass owner_quote: the owner's recent words asking for it; otherwise it becomes a proposal.",
    properties: { item: { type: 'string' }, action: { type: 'string' }, args: { type: 'array', items: { type: 'string' } }, opts: { type: 'object' }, reason: { type: 'string' }, owner_quote: { type: 'string' } },
    required: ['action', 'reason'],
  },
  wf_propose: {
    description: 'Propose an operator action for the owner to confirm.',
    properties: { item: { type: 'string' }, action: { type: 'string' }, args: { type: 'array', items: { type: 'string' } }, opts: { type: 'object' }, reason: { type: 'string' } },
    required: ['action', 'reason'],
  },
  wf_spawn: { description: 'Start a read-only helper session for this item (at most 2).', properties: { prompt: { type: 'string' } }, required: ['prompt'] },
  wf_create: { description: "Create an item from a line '[<level>] [<KEY>] <title>' or fields.", properties: { line: { type: 'string' }, title: { type: 'string' }, key: { type: 'string' }, autonomy: { type: 'string' } } },
  wf_load: { description: 'Load items from a source.', properties: { source: { type: 'string' }, repo: { type: 'string' } }, required: ['source'] },
  wf_reload: { description: 'Reload the workflow file.', properties: {} },
};

interface Pending {
  events: string[];
  firstAt: number;
  important: boolean;
}

export class Hub {
  e: Engine;
  viewers = new Map<string, number>();
  pending = new Map<string, Pending>();
  crashes = new Map<string, number[]>();
  lineBuf = new Map<string, string>();
  private timer?: NodeJS.Timeout;
  private finalTimers = new Map<number, NodeJS.Timeout>();

  constructor(e: Engine) {
    this.e = e;
    e.on('event', (ev: { item: number | null; type: string; data: Record<string, unknown> }) => this.onEvent(ev));
    e.on('item-created', (id: number) => {
      if (this.e.global().coordinator)
        void this.startCoordinator(id).catch((err) => {
          if (!this.e.stopping) this.e.event(id, 'coordinator_failed', { error: (err as Error).message });
        });
    });
  }

  start() {
    this.timer = setInterval(() => this.tick(), 400);
    this.timer.unref();
    if (this.e.latest?.wf.global) void this.startGlobal().catch((err) => this.e.event(null, 'global_failed', { error: (err as Error).message }));
  }

  stop() {
    clearInterval(this.timer);
    for (const t of this.finalTimers.values()) clearTimeout(t);
  }

  coordId(item: number) {
    return `wi${item}-coordinator`;
  }

  // ------------------------------------------------------------ host sessions

  private hostLaunch(role: 'coordinator' | 'global' | 'helper', host: AgentHostDef, item: Item | null, sid: string, resume: string | null, extraPrompt?: string) {
    const g = this.e.global();
    const actor = g.actors[host.actor] as AgentActor;
    const adapter = this.e.adapterFor(item, host.actor, actor.adapter);
    const base = host.prompt && existsSync(resolve(this.e.home, host.prompt)) ? readFileSync(resolve(this.e.home, host.prompt), 'utf8') : '';
    const intro =
      role === 'global'
        ? 'You are the global agent of wf. Use the wf_* tools to see and steer items.'
        : role === 'helper'
          ? `You are a read-only helper for ${item?.name}. Answer and report; do not edit files.`
          : `You coordinate ${item?.name} (WI-${item?.id}). wf informs you of events; use the wf_* tools.`;
    const permissions = role === 'helper' || (role === 'coordinator' && host.edits === 'never') ? 'read_only' : actor.permissions;
    return {
      adapter,
      launch: buildLaunch({
        actor,
        adapter,
        adapterDef: g.adapters[adapter],
        level: item?.autonomy ?? g.autonomy.default,
        permissions,
        prompt: [base.trim(), intro, extraPrompt ?? ''].filter(Boolean).join('\n\n'),
        resume,
        home: this.e.home,
        env: this.e.baseEnv(item, sid, true),
        disallowed: g.security.agent_disallowed_commands,
        mockFile: actor.mock,
        role,
      }),
      permissions,
    };
  }

  liveCoordinators(): SessionRow[] {
    return this.e.store.sessions().filter((s) => s.role === 'coordinator' && this.e.sessions.get(s.id));
  }

  async startCoordinator(itemId: number, wake = false): Promise<void> {
    const g = this.e.global();
    const host = g.coordinator;
    if (!host) return;
    const item = this.e.mustItem(itemId);
    const sid = this.coordId(itemId);
    if (this.e.sessions.get(sid)) return;
    // max_live_coordinators: hibernate the stalest unviewed one, or wait hibernated
    const live = this.liveCoordinators();
    if (live.length >= this.e.global().limits.max_live_coordinators) {
      const victim = live.filter((s) => !this.viewers.get(s.id)).sort((a, b) => (a.last_output_at ?? 0) - (b.last_output_at ?? 0))[0];
      if (!victim) {
        this.markHibernated(sid, itemId);
        return;
      }
      await this.hibernate(victim.id);
    }
    const prev = this.e.store.session(sid);
    const { adapter, launch, permissions } = this.hostLaunch('coordinator', host, item, sid, wake ? (prev?.agent_session ?? null) : null);
    this.e.spawnSession(
      { id: sid, item_id: itemId, role: 'coordinator', name: 'coordinator', step_run: null, actor: host.actor, adapter, state: 'running', agent_session: launch.agentSession, interactive: 1, flags: { permissions, prompt_patterns: promptPatterns(adapter, g.adapters[adapter]?.prompt_patterns) } },
      launch.argv,
      item.workspace ?? this.e.home,
      launch.env,
      wake,
    );
    this.watchCrash(sid);
  }

  async startGlobal(wake = false): Promise<void> {
    const g = this.e.global();
    const host = g.global;
    if (!host || this.e.sessions.get('global')) return;
    const prev = this.e.store.session('global');
    const { adapter, launch, permissions } = this.hostLaunch('global', host, null, 'global', wake ? (prev?.agent_session ?? null) : null);
    this.e.spawnSession(
      { id: 'global', item_id: null, role: 'global', name: 'global', step_run: null, actor: host.actor, adapter, state: 'running', agent_session: launch.agentSession, interactive: 1, flags: { permissions, prompt_patterns: promptPatterns(adapter, g.adapters[adapter]?.prompt_patterns) } },
      launch.argv,
      this.e.home,
      launch.env,
      wake,
    );
    this.watchCrash('global');
  }

  private markHibernated(sid: string, itemId: number) {
    const row = this.e.store.session(sid);
    if (row) this.e.store.patchSession(sid, { state: 'hibernated' });
    else
      this.e.store.addSession({
        id: sid,
        item_id: itemId,
        role: 'coordinator',
        name: 'coordinator',
        step_run: null,
        actor: this.e.global().coordinator?.actor ?? null,
        adapter: null,
        state: 'hibernated',
        agent_session: null,
        log: resolve(this.e.runDir, 'sessions', `${sid}.log`),
        interactive: 1,
        flags: {},
        started_at: this.e.now(),
        ended_at: null,
        last_output_at: null,
        last_input_at: null,
        exit_code: null,
      });
    this.e.changed(itemId);
  }

  private watchCrash(sid: string) {
    const live = this.e.sessions.get(sid);
    live?.exited.then((code) => {
      const row = this.e.store.session(sid);
      if (!row || row.state === 'hibernated' || code === 0) return;
      const item = row.item_id ? this.e.store.item(row.item_id) : null;
      if (item && FINAL.includes(item.status)) return;
      const now = this.e.now();
      const recent = (this.crashes.get(sid) ?? []).filter((t) => now - t < 600_000);
      recent.push(now);
      this.crashes.set(sid, recent);
      this.e.store.patchSession(sid, { state: 'crashed' });
      if (recent.length > 3) return this.e.changed(row.item_id ?? undefined);
      setTimeout(() => {
        if (row.role === 'global') void this.startGlobal(true);
        else if (row.item_id) void this.startCoordinator(row.item_id, true);
      }, 1000).unref();
    });
  }

  async hibernate(sid: string) {
    if (!this.e.sessions.get(sid)) return;
    this.e.store.patchSession(sid, { state: 'hibernated' });
    await this.e.sessions.stop(sid, 2000);
    this.e.store.patchSession(sid, { state: 'hibernated' });
    this.e.changed();
  }

  /** Wake a hibernated host session (selecting, attaching, typing, important inform). */
  async wake(sid: string) {
    const row = this.e.store.session(sid);
    if (!row || this.e.sessions.get(sid)) return;
    if (row.role === 'global') await this.startGlobal(true);
    else if (row.role === 'coordinator' && row.item_id) await this.startCoordinator(row.item_id, true);
  }

  coordinatorDown(item: Item): boolean {
    if (!this.e.global().coordinator || FINAL.includes(item.status)) return false;
    const row = this.e.store.session(this.coordId(item.id));
    return !!row && row.state === 'crashed';
  }

  // ------------------------------------------------------------ informs (AGT-3)

  private onEvent(ev: { item: number | null; type: string; data: Record<string, unknown> }) {
    if (ev.item === null) return;
    const host = this.e.global().coordinator;
    const g = this.e.global().global;
    const item = this.e.store.item(ev.item);
    if (!item) return;
    const text = informText(this.e, item, ev.type, ev.data);
    if (host?.inform.includes(ev.type)) this.queue(this.coordId(ev.item), text, IMPORTANT.includes(ev.type), item.id);
    if (g?.inform.includes(ev.type) && ['blocked', 'done', 'gate_opened'].includes(ev.type)) this.queue('global', text, false, item.id);
    if (ev.type === 'done' || ev.type === 'dropped' || ev.type === 'cancelled') {
      const grace = host ? this.e.clock.ms(host.final_grace) : 0;
      const t = setTimeout(() => void this.e.sessions.stop(this.coordId(ev.item as number), 2000), grace);
      t.unref();
      this.finalTimers.set(ev.item, t);
    }
    if (ev.type === 'decided' && ev.data.kind === 'proposal' && ev.data.choice === 'confirm') void this.executeProposal(Number(ev.data.decision));
  }

  queue(sid: string, text: string, important: boolean, item?: number) {
    const p = this.pending.get(sid) ?? { events: [], firstAt: this.e.now(), important: false };
    // one line per item: "[wf] WI-2 title: a · b"
    const it = item !== undefined ? this.e.store.item(item) : undefined;
    const prefix = it ? `[wf] WI-${it.id} ${it.title}: ` : '';
    const i = prefix ? p.events.findIndex((x) => x.startsWith(prefix)) : -1;
    if (i >= 0) p.events[i] = `${p.events[i]} · ${text}`;
    else p.events.push(it ? informLine(it, [text]) : text);
    p.important ||= important;
    this.pending.set(sid, p);
  }

  private tick() {
    const now = this.e.now();
    for (const [sid, p] of this.pending) {
      const row = this.e.store.session(sid);
      const host = sid === 'global' ? this.e.global().global : this.e.global().coordinator;
      if (!row || !host) {
        this.pending.delete(sid);
        continue;
      }
      const live = this.e.sessions.get(sid);
      if (!live) {
        if (p.important && row.state === 'hibernated') void this.wake(sid);
        continue;
      }
      if (now - p.firstAt < this.e.clock.ms(host.debounce)) continue;
      const quiet = this.e.clock.ms(this.e.global().defaults.person_quiet);
      if (now - live.lastOutputAt < IDLE_MS || (live.personInputAt && now - live.personInputAt < quiet)) continue;
      // never type into a line the person has started but not sent
      if (this.lineBuf.get(sid)) continue;
      // one line per item, sent one by one so a TUI never receives a bare newline mid-message
      live.write(`${p.events.join(' | ')}\r`);
      this.pending.delete(sid);
    }
    // hibernate idle, unviewed hosts
    for (const s of this.e.store.sessions()) {
      if (s.role !== 'coordinator' && s.role !== 'global') continue;
      const live = this.e.sessions.get(s.id);
      if (!live || this.viewers.get(s.id) || this.pending.has(s.id)) continue;
      const host = s.role === 'global' ? this.e.global().global : this.e.global().coordinator;
      if (host && now - Math.max(live.lastOutputAt, live.lastInputAt) > this.e.clock.ms(host.hibernate_after)) void this.hibernate(s.id);
    }
    // child questions: relay to the person after relay_timeout or when the coordinator is down
    for (const d of this.e.store.openDecisions()) {
      if (d.kind !== 'question' || d.data.relayed) continue;
      const item = this.e.store.item(d.item_id);
      const coordLive = item ? !!this.e.sessions.get(this.coordId(item.id)) || this.e.store.session(this.coordId(item.id))?.state === 'hibernated' : false;
      if ((d.due_at && now >= d.due_at) || !coordLive || !this.e.global().coordinator) {
        this.e.store.patchDecision(d.id, { data: { ...d.data, relayed: true } });
        this.e.changed(d.item_id);
      }
    }
    // sessions' output times for the store (used by sections and the UI)
    for (const [id, l] of this.e.sessions.live) {
      const row = this.e.store.session(id);
      if (row && row.last_output_at !== l.lastOutputAt) this.e.store.patchSession(id, { last_output_at: l.lastOutputAt });
    }
  }

  // ------------------------------------------------------------ person input

  /** A person typed into a session: wake it, remember whole lines as owner prompts (AGT-8). */
  personInput(sid: string, data: string) {
    const row = this.e.store.session(sid);
    if (!row) return false;
    if (!this.e.sessions.get(sid)) {
      void this.wake(sid);
      return false;
    }
    this.e.sessions.write(sid, data, true);
    this.e.store.patchSession(sid, { last_input_at: this.e.now() });
    let buf = (this.lineBuf.get(sid) ?? '') + data;
    let i = buf.search(/[\r\n]/);
    while (i >= 0) {
      const line = buf.slice(0, i).trim();
      if (line) {
        this.e.store.addOwnerPrompt(sid, line, this.e.now());
        // a person answering a child agent closes its question
        for (const d of this.e.store.openDecisions(row.item_id ?? -1)) if (d.kind === 'question' && d.data.from === sid) this.e.store.closeDecision(d.id, 'answered', line, this.e.now());
      }
      buf = buf.slice(i + 1);
      i = buf.search(/[\r\n]/);
    }
    this.lineBuf.set(sid, buf.replace(/\x7f/g, ''));
    this.e.changed(row.item_id ?? undefined);
    return true;
  }

  // ------------------------------------------------------------ tools (AGT-7)

  private itemArg(row: SessionRow, arg: unknown): Item {
    if (row.role !== 'global') {
      if (row.item_id === null) throw new OpError(400, 'this session has no item');
      if (arg !== undefined && parseItemId(String(arg)) !== row.item_id) throw new OpError(403, 'this session can only act on its own item');
      return this.e.mustItem(row.item_id);
    }
    if (arg === undefined) throw new OpError(400, 'item is required');
    return this.e.mustItem(parseItemId(String(arg)));
  }

  describe(item: Item) {
    const sec = sectionOf(this.e, item, this.coordinatorDown(item));
    const wf = this.e.flow(item.version_id);
    const stage = wf.stages[item.stage];
    const ctx = entryContext(this.e.store, wf, item);
    const route = wf.workflows.find((w) => w.id === item.route);
    return {
      id: `WI-${item.id}`,
      key: item.key,
      title: item.title,
      route_title: route?.title ?? item.route,
      stage_title: stageTitle(wf, item.stage),
      stage_description: stage?.description ?? null,
      visit: this.e.store.visits(item.id, item.stage),
      max_visits: stage?.max_visits ?? 'unbounded',
      entered_at: this.e.store.trail(item.id).at(-1)?.ts ?? item.created_at,
      context: ctx,
      blocked_reason: item.blocked_reason,
      ask: item.ask,
      name: item.name,
      status: item.status,
      autonomy: item.autonomy,
      route: item.route,
      stage: item.stage,
      section: sec.section,
      reason: sec.reason,
      rev: item.rev,
      carried: item.carried,
      progress: this.e.progress(item),
      steps: this.e.store
        .stepRuns(item.id)
        .slice(-60)
        .map((r) => ({
          id: r.id,
          stage: r.stage,
          stage_title: stageTitle(wf, r.stage),
          entry: r.entry,
          visit: r.visit,
          step: r.step,
          actor: r.actor,
          kind: wf.stages[r.stage]?.steps.find((x) => x.id === r.step)?.kind ?? null,
          attempt: r.attempt,
          status: r.status,
          outcome: r.outcome,
          error: r.error,
          outputs: r.outputs,
          session: r.session_id,
          started_at: r.started_at,
          ended_at: r.ended_at,
        })),
      open: this.e.store.openDecisions(item.id).map((d) => ({
        id: d.id,
        kind: d.kind,
        ref: d.ref,
        prompt: d.prompt,
        choices: d.choices,
        labels: d.stage ? choiceLabels(wf, d.stage, d.kind, d.choices, (d.data.map as Record<string, string>) ?? {}) : {},
        comment: d.data.comment ?? null,
        relayed: !!d.data.relayed,
        from: d.data.from ?? null,
      })),
      sessions: this.e.store.sessions(item.id).map((s) => this.sessionView(s)),
      trail: this.e.store.trail(item.id),
      fields: item.fields,
      labels: item.labels,
    };
  }

  /** A session for the UI: state glyph, labels, live or not (UI-5). */
  sessionView(s: SessionRow) {
    const live = this.e.sessions.get(s.id);
    const now = this.e.now();
    let state: 'working' | 'needs_you' | 'idle' | 'done' | 'asleep' | 'crashed' = 'done';
    if (s.state === 'hibernated') state = 'asleep';
    else if (s.state === 'crashed') state = 'crashed';
    else if (live) {
      const patterns = (s.flags.prompt_patterns as string[] | undefined) ?? [];
      if (waitsForPerson(live.tail, patterns)) state = 'needs_you';
      else state = now - live.lastOutputAt < 3000 ? 'working' : 'idle';
    }
    return {
      id: s.id,
      role: s.role,
      name: s.name,
      state: s.state,
      glyph: state,
      live: !!live,
      adapter: s.adapter,
      actor: s.actor,
      permissions: (s.flags.permissions as string | undefined) ?? null,
      interactive: !!s.interactive,
      step_run: s.step_run,
      started_at: s.started_at,
      ended_at: s.ended_at,
      exit_code: s.exit_code,
    };
  }

  async tool(sid: string, name: string, args: Record<string, unknown>): Promise<unknown> {
    const row = this.e.store.session(sid);
    if (!row) throw new OpError(403, `unknown session '${sid}'`);
    const role = row.role === 'step' ? 'step' : row.role;
    if (!TOOLS_BY_ROLE[role]?.includes(name) && name !== 'wf_can_edit') throw new OpError(403, `${role} sessions cannot use ${name}`);
    const e = this.e;
    switch (name) {
      case 'wf_context': {
        const item = this.itemArg(row, undefined);
        if (row.role !== 'step') return { item: this.describe(item) };
        const run = e.store.stepRun(row.step_run as number);
        const stage = e.flow(item.version_id).stages[run?.stage ?? item.stage];
        const step = stage.steps.find((s) => s.id === run?.step);
        let mockField = (item.fields.mock as Record<string, unknown> | undefined)?.[step?.id ?? ''];
        // a list of results: one per run of the step on this item
        if (Array.isArray(mockField)) {
          const n = e.store.stepRuns(item.id).filter((r) => r.step === step?.id && r.status !== 'skipped' && r.id <= (run?.id ?? 0)).length;
          mockField = mockField[Math.min(Math.max(n, 1) - 1, mockField.length - 1)];
        }
        return {
          item: { ...e.itemView(item), fields: item.fields },
          stage: stage.id,
          visit: run?.visit,
          attempt: run?.attempt,
          step: step?.id,
          prompt: step ? e.agentPrompt(item, stage, step) : '',
          inputs: step ? e.inputs(item, step) : {},
          carried: item.carried,
          outputs: Object.fromEntries(Object.entries(step?.output ?? {}).map(([k, p]) => [k, e.schema(p)])),
          outcomes: step?.outcomes ?? null,
          workspace: item.workspace,
          mock: e.mode === 'mock' || row.adapter === 'mock' ? mockField : undefined,
        };
      }
      case 'wf_submit': {
        const h = e.submitters.get(sid);
        if (!h) return { ok: false, message: 'this step is not waiting for a submission', retry_after_ms: 200 };
        try {
          return h({ outputs: args.outputs as Record<string, unknown>, outcome: args.outcome as string | undefined });
        } catch (err) {
          return { ok: false, message: `wf could not check the submission: ${(err as Error).message}` };
        }
      }
      case 'wf_item':
        return this.describe(this.itemArg(row, args.item));
      case 'wf_items':
        return e.store
          .items()
          .map((i) => ({ ...sectionOf(e, i, this.coordinatorDown(i)), id: `WI-${i.id}`, name: i.name, stage: i.stage, status: i.status }))
          .filter((i) => !args.section || i.section === args.section);
      case 'wf_message': {
        const item = row.item_id ? e.mustItem(row.item_id) : this.itemArg(row, args.item);
        const to = String(args.to ?? '');
        const target = this.resolveTarget(item, to);
        if (!target) throw new OpError(404, `no session '${to}' on WI-${item.id}`);
        const text = `[from ${row.name}] ${String(args.text ?? '')}`;
        if (e.sessions.get(target.id)) e.sessions.write(target.id, `${text}\r`);
        else if (target.role === 'coordinator') {
          this.queue(target.id, text, true);
          await this.wake(target.id);
        } else if (target.role === 'step' && target.agent_session) {
          // a message to an ended child starts a read-only helper resuming it
          return this.spawnHelper(row, item, text, target.agent_session);
        } else throw new OpError(409, `session ${target.id} is not running`);
        for (const d of e.store.openDecisions(item.id)) if (d.kind === 'question' && d.data.from === target.id) e.store.closeDecision(d.id, 'answered', String(args.text), e.now());
        e.changed(item.id);
        return { ok: true };
      }
      case 'wf_ask': {
        const item = row.item_id ? e.mustItem(row.item_id) : this.itemArg(row, args.item);
        const q = String(args.question ?? '');
        if (row.role === 'step') {
          const host = e.global().coordinator;
          const due = host ? e.now() + e.clock.ms(host.relay_timeout) : e.now();
          const d = e.store.addDecision({ item_id: item.id, kind: 'question', stage: item.stage, visit: null, entry: item.entry, ref: row.name, prompt: q, choices: [], data: { from: sid }, created_at: e.now(), due_at: due });
          e.event(item.id, 'child_question', { decision: d.id, from: sid, question: q });
          return { ok: true, message: 'asked; the answer will be typed into this session' };
        }
        await runOp(e, item.id, { action: 'ask', args: [q], reason: 'agent asks the owner', by: sid });
        return { ok: true };
      }
      case 'wf_op':
        return this.agentOp(row, args, false);
      case 'wf_propose':
        return this.agentOp(row, args, true);
      case 'wf_spawn': {
        const item = this.itemArg(row, undefined);
        return this.spawnHelper(row, item, String(args.prompt ?? ''), null);
      }
      case 'wf_create': {
        this.countOwnAction(row, null, 'create', true);
        const input: CreateInput = args.line ? { ...parseLine(String(args.line), e.global().autonomy.levels) } : { title: String(args.title ?? ''), key: args.key as string | undefined, autonomy: args.autonomy as string | undefined };
        const it = e.create(input);
        return { id: `WI-${it.id}`, name: it.name };
      }
      case 'wf_load':
        this.countOwnAction(row, null, 'load', true);
        return loadSource(e, String(args.source), { repo: args.repo as string | undefined });
      case 'wf_reload':
        return e.reload();
      case 'wf_can_edit':
        return this.canEdit(row, args);
    }
    throw new OpError(400, `unknown tool ${name}`);
  }

  private resolveTarget(item: Item, to: string): SessionRow | undefined {
    const sessions = this.e.store.sessions(item.id);
    if (to === 'coordinator') return sessions.find((s) => s.role === 'coordinator');
    return sessions.find((s) => s.id === to) ?? sessions.filter((s) => s.role === 'step' && (s.name === to || s.name.startsWith(`${to}/`))).at(-1);
  }

  private async spawnHelper(row: SessionRow, item: Item, prompt: string, resume: string | null) {
    const host = this.e.global().coordinator;
    if (!host) throw new OpError(409, 'no coordinator is configured, so no helpers');
    const live = this.e.store.sessions(item.id).filter((s) => s.role === 'helper' && this.e.sessions.get(s.id));
    if (live.length >= MAX_HELPERS) throw new OpError(409, `at most ${MAX_HELPERS} helpers per item`);
    const n = this.e.store.sessions(item.id).filter((s) => s.role === 'helper').length + 1;
    const sid = `wi${item.id}-helper-${n}`;
    const { adapter, launch } = this.hostLaunch('helper', host, item, sid, resume, prompt);
    this.e.spawnSession(
      { id: sid, item_id: item.id, role: 'helper', name: `helper-${n}`, step_run: null, actor: host.actor, adapter, state: 'running', agent_session: launch.agentSession, interactive: 1, flags: { permissions: 'read_only', by: row.id } },
      launch.argv,
      item.workspace ?? this.e.home,
      launch.env,
    );
    return { ok: true, session: sid };
  }

  /** Writer lock (AGT-6) and remote-command deny (SAF-3), asked by the PreToolUse hook. */
  canEdit(row: SessionRow, args: Record<string, unknown>): { allow: boolean; reason?: string } {
    const tool = String(args.tool ?? '');
    const command = String(args.command ?? '');
    if (tool === 'Bash' && command) {
      const deny = [...REMOTE_COMMANDS, ...this.e.global().security.agent_disallowed_commands];
      const words = command.split(/[;&|()\s]+/).filter(Boolean);
      const bad = words.find((w) => deny.includes(w.split('/').pop() as string));
      if (bad) return { allow: false, reason: `wf: '${bad}' is not allowed for agents` };
      if (/\bgit\s+(push|fetch|clone|pull)\b/.test(command)) return { allow: false, reason: 'wf: agents never push, fetch, pull or clone' };
    }
    const editing = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'].includes(tool);
    if (!editing) return { allow: true };
    if (row.role === 'helper' || row.flags.permissions === 'read_only') return { allow: false, reason: 'wf: this session is read-only' };
    if (row.role === 'coordinator') {
      const host = this.e.global().coordinator;
      if (host?.edits === 'never') return { allow: false, reason: 'wf: the coordinator does not edit (edits: never)' };
      const writer = this.e.store.sessions(row.item_id).find((s) => s.role === 'step' && this.e.sessions.get(s.id) && s.flags.permissions !== 'read_only');
      if (writer) return { allow: false, reason: `wf: ${writer.name} is writing; wait until it finishes` };
    }
    return { allow: true };
  }

  private countOwnAction(row: SessionRow, item: number | null, action: string, own: boolean) {
    const host = row.role === 'global' ? this.e.global().global : this.e.global().coordinator;
    if (own && host) {
      if (!host.own_initiative) throw new OpError(403, 'own_initiative is off for this agent');
      const n = this.e.store.agentActionsSince(row.id, this.e.now() - 3_600_000);
      if (n >= host.max_own_actions_per_hour) throw new OpError(429, `at most ${host.max_own_actions_per_hour} own actions per hour`);
    }
    this.e.store.addAgentAction(row.id, item, action, this.e.now());
  }

  /** The owner's-word rule (AGT-8). */
  async agentOp(row: SessionRow, args: Record<string, unknown>, propose: boolean): Promise<unknown> {
    const item = this.itemArg(row, args.item);
    const action = String(args.action) as OpAction;
    const opArgs = ((args.args as unknown[]) ?? []).map(String);
    const opts = (args.opts as Record<string, string>) ?? {};
    const reason = String(args.reason ?? '');
    const harmless = (() => {
      if (!OWN_INITIATIVE.includes(action)) return false;
      if (action === 'rerun') return this.e.store.lastStepRun(item.id, opArgs[0] ?? '', item.stage)?.status === 'failed';
      if (action === 'set_autonomy') {
        const lv = this.e.flow(item.version_id).autonomy.levels;
        return lv.indexOf(opArgs[0]) >= 0 && lv.indexOf(opArgs[0]) < lv.indexOf(item.autonomy);
      }
      return true;
    })();
    const canSeeOwner = row.adapter !== 'shell';
    const quote = String(args.owner_quote ?? '').trim().toLowerCase();
    const prompts = this.e.store.ownerPrompts(row.id, this.e.now() - 3_600_000).map((p) => p.toLowerCase());
    const quoted = canSeeOwner && quote.length >= 3 && prompts.some((p) => p.includes(quote));
    if (!propose && (harmless || quoted)) {
      this.countOwnAction(row, item.id, action, harmless && !quoted);
      const res = await runOp(this.e, item.id, { action, args: opArgs, opts, reason, by: row.id });
      return { ok: true, item: this.describe(res) };
    }
    const d = this.e.store.addDecision({
      item_id: item.id,
      kind: 'proposal',
      stage: item.stage,
      visit: null,
      entry: item.entry,
      ref: `${action} ${opArgs.join(' ')}`.trim(),
      prompt: `${row.name} proposes: ${action} ${opArgs.join(' ')} — ${reason}`,
      choices: ['confirm', 'dismiss'],
      data: { action, args: opArgs, opts, reason, by: row.id },
      created_at: this.e.now(),
      due_at: null,
    });
    this.e.changed(item.id);
    return { ok: true, proposed: d.id, message: propose ? 'proposed to the owner' : 'this needs the owner: no recent owner prompt asks for it, so it became a proposal' };
  }

  private async executeProposal(decisionId: number) {
    const d = this.e.store.decision(decisionId) as Decision;
    try {
      await runOp(this.e, d.item_id, { action: d.data.action as OpAction, args: d.data.args as string[], opts: d.data.opts as Record<string, string>, reason: `${String(d.data.reason)} (confirmed by the owner)`, by: `owner via ${String(d.data.by)}` });
    } catch (err) {
      this.e.event(d.item_id, 'proposal_failed', { decision: d.id, error: (err as Error).message });
    }
  }
}

export function parseItemId(s: string): number {
  const m = /^(?:WI-|wi)?(\d+)$/i.exec(s.trim());
  if (!m) throw new OpError(400, `'${s}' is not an item id like WI-3`);
  return Number(m[1]);
}
