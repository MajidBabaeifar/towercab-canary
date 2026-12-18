// Plain-language context for people (UI-4, UI-8, AGT-3): why an item is where it is, what a
// choice leads to, and informs as sentences instead of JSON.

import type { Edge, Workflow } from '../config/types.ts';
import { FINAL, type Item, type Store, type StepRun } from '../store.ts';
import type { Engine } from './engine.ts';

export function stageTitle(wf: Workflow, id: string): string {
  if (id === 'done') return 'Done';
  if (id === 'dropped') return 'Dropped';
  if (id === 'blocked') return 'Blocked';
  if (id === '@start') return 'Start over';
  return wf.stages[id]?.title ?? id;
}

/** The text a step produced: a report summary, verdict notes, a question, or its error. */
export function runText(run: StepRun | undefined): string | null {
  if (!run) return null;
  for (const v of Object.values(run.outputs)) {
    if (v && typeof v === 'object') {
      const o = v as Record<string, unknown>;
      for (const k of ['question', 'summary', 'notes', 'message']) if (typeof o[k] === 'string' && o[k]) return String(o[k]);
    } else if (typeof v === 'string' && v) return v;
  }
  return run.error;
}

export interface EntryContext {
  /** stage the item came from, if any */
  from: string | null;
  fromTitle: string | null;
  outcome: string | null;
  /** the trail reason of this stage entry */
  reason: string;
  /** what the step that decided the outcome said */
  text: string | null;
  /** a step agent's open question, if any */
  question: string | null;
  /** the step whose result brought the item here */
  step: string | null;
}

/** Why the item entered its current stage. */
export function entryContext(store: Store, wf: Workflow, item: Item): EntryContext {
  const trail = store.trail(item.id);
  const entry = trail.at(-1);
  const reason = entry?.reason ?? '';
  const m = /^([\w-]+): ([\w@-]+)/.exec(reason);
  const from = m && wf.stages[m[1]] ? m[1] : null;
  const outcome = m ? m[2] : null;
  // the last run of the previous stage visit that ended with this outcome (or any run of it)
  const runs = store.stepRuns(item.id).filter((r) => r.stage === from && r.entry < item.entry && r.status !== 'skipped');
  const deciding = runs.filter((r) => r.outcome === outcome).at(-1) ?? runs.at(-1);
  const q = store.openDecisions(item.id).find((d) => d.kind === 'question');
  return { from, fromTitle: from ? stageTitle(wf, from) : null, outcome, reason, text: runText(deciding), question: q ? String(q.prompt) : null, step: deciding?.step ?? null };
}

/** What each choice of a decision leads to, as a short label: "Rework → Spec". */
export function choiceLabels(wf: Workflow, stage: string, kind: string, choices: string[], map: Record<string, string> = {}): Record<string, string> {
  const def = wf.stages[stage];
  const out: Record<string, string> = {};
  const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1).replace(/_/g, ' ');
  for (const c of choices) {
    const outcome = kind === 'approval' ? (map[c] ?? (c === 'approve' ? 'pass' : c)) : c;
    const edge: Edge | undefined = def?.on[outcome];
    let target: string | undefined;
    if (edge) target = 'branches' in edge ? undefined : edge.to;
    if (!edge && outcome === 'pass') {
      out[c] = cap(c);
      continue;
    }
    if (kind === 'approval') out[c] = target && target !== stage ? `${cap(c)} → ${stageTitle(wf, target)}` : cap(c);
    else out[c] = target ? stageTitle(wf, target) : cap(c);
  }
  return out;
}

function short(s: string, n = 140): string {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > n ? `${one.slice(0, n - 1)}…` : one;
}

/** UI-11: what needs the person, which agent it concerns, and why. The page shows it with a link
 * to the coordinator and nothing to answer with. */
export interface Attention {
  what: string;
  who: string;
  why: string | null;
  /** a session the box may point at besides the coordinator (a waiting prompt) */
  session: string | null;
}

export interface AttentionInput {
  section: string;
  reason: string;
  status: string;
  blocked_reason: string | null;
  ask: string | null;
  stage_title: string;
  context: EntryContext;
  open: { kind: string; ref: string; prompt: string | null; relayed: boolean; by: string | null }[];
  sessions: { id: string; role: string; name: string; glyph: string }[];
  /** names of the steps running now */
  running: string[];
}

export function attentionOf(a: AttentionInput): Attention | null {
  if (a.section !== 'your_move') return null;
  const c = a.context;
  const cameFrom = c.fromTitle ? `Came from ${c.fromTitle} (${c.outcome})${c.text ? `: ${short(c.text, 300)}` : ''}` : c.reason || null;
  const about = c.step ?? a.running[0] ?? 'the coordinator';
  if (a.status === 'blocked') return { what: 'Blocked', who: c.step ?? a.running[0] ?? 'the item', why: a.blocked_reason, session: null };
  const waiting = a.sessions.find((s) => s.glyph === 'needs_you');
  if (waiting) {
    const coord = waiting.role === 'coordinator';
    return { what: `${coord ? 'The coordinator' : waiting.name} stopped at a prompt in its terminal`, who: coord ? 'the coordinator' : waiting.name, why: a.reason, session: coord ? null : waiting.id };
  }
  const pick = (k: string) => a.open.find((o) => o.kind === k);
  const approval = pick('approval');
  if (approval) return { what: `${a.stage_title}: approve?`, who: about, why: approval.prompt ?? cameFrom, session: null };
  const person = pick('person');
  if (person) return { what: `${a.stage_title}: where next?`, who: about, why: cameFrom ?? person.prompt, session: null };
  const proposal = pick('proposal');
  if (proposal) return { what: `${proposal.by ?? 'An agent'} proposes an action`, who: proposal.by ?? 'an agent', why: proposal.prompt, session: null };
  const held = pick('held') ?? pick('complete');
  if (held) return { what: held.kind === 'held' ? `${held.ref} finished while you were typing` : `Is ${held.ref} finished?`, who: held.ref, why: held.prompt, session: null };
  const question = a.open.find((o) => o.kind === 'question' && o.relayed);
  if (question) return { what: `${question.ref} asks`, who: question.ref, why: question.prompt, session: null };
  if (a.ask) return { what: 'The coordinator asks you', who: 'the coordinator', why: a.ask, session: null };
  return { what: a.reason.charAt(0).toUpperCase() + a.reason.slice(1), who: a.running[0] ?? 'the coordinator', why: null, session: null };
}

/** UI-15: what a step run meant for the item, in a sentence. */
export function runMeaning(wf: Workflow, item: Item, trail: { id: number; stage: string; reason: string }[], runs: StepRun[], run: StepRun): string {
  if (run.status === 'queued') return 'Waiting for a free session slot.';
  if (run.status === 'running' || run.status === 'waiting') return `Still running; ${stageTitle(wf, run.stage)} goes on when it finishes.`;
  if (run.status === 'skipped') return 'Skipped: its condition was false.';
  if (run.status === 'cancelled') return 'Stopped before it finished.';
  const verdict = Object.values(run.outputs).find((v) => v && typeof v === 'object' && typeof (v as Record<string, unknown>).verdict === 'string') as Record<string, unknown> | undefined;
  const did =
    run.status === 'failed'
      ? `It failed${run.error ? ` (${short(run.error, 120)})` : ''}`
      : verdict
        ? `It gave the verdict ${String(verdict.verdict)}`
        : run.outcome && run.outcome !== 'pass'
          ? `It ended with ${run.outcome}`
          : 'It finished';
  if (runs.some((r) => r.entry === run.entry && r.step === run.step && r.attempt > run.attempt)) return `${did}, so tcb tried it again.`;
  const next = trail.find((t) => t.id > run.entry);
  if (!next) {
    if (item.status === 'blocked') return `${did}; the item is blocked.`;
    if (FINAL.includes(item.status)) return `${did}; the item is ${item.status}.`;
    return `${did}; ${stageTitle(wf, run.stage)} is still open.`;
  }
  const moved = next.reason.startsWith(`${run.stage}:`) || next.reason.startsWith('interview:');
  const where = ['done', 'dropped', 'cancelled'].includes(next.stage) ? `the item was ${next.stage}` : next.stage === run.stage ? `${stageTitle(wf, run.stage)} ran again` : `the item went to ${stageTitle(wf, next.stage)}`;
  return moved ? `${did}, so ${where}.` : `${did}. Later ${where} (${short(next.reason, 80)}).`;
}

/** One inform as a sentence (AGT-3). */
export function informText(e: Engine, item: Item, type: string, data: Record<string, unknown>): string {
  const wf = e.flow(item.version_id);
  switch (type) {
    case 'gate_opened': {
      const choices = (data.choices as string[] | undefined) ?? [];
      return `${stageTitle(wf, item.stage)} is open and waits for the owner (${choices.join(' | ')})`;
    }
    case 'blocked':
      return `blocked: ${short(String(data.reason ?? ''))}`;
    case 'step_failed':
      return `${String(data.step)} failed on try ${String(data.attempt)}: ${short(String(data.error ?? ''))}`;
    case 'verdict':
      return `${String(data.step)} gave verdict ${String(data.value)}${data.outcome !== data.value ? ` (→ ${String(data.outcome)})` : ''}`;
    case 'child_question':
      return `${String(data.from)} asks: "${short(String(data.question ?? ''))}". Answer it yourself if you can, else ask the owner here; pass the answer on with tcb_message to "${String(data.from)}"`;
    case 'child_prompt':
      return `${String(data.from)} stopped at a prompt in its terminal ("${short(String(data.screen ?? ''), 200)}"). Ask the owner if needed, then answer it with tcb_message to "${String(data.from)}" and keys: true`;
    case 'interview_waiting': {
      const missing = (data.missing as string[] | undefined) ?? [];
      return `before work starts, interview the owner in this terminal for: ${missing.join(', ')}. Read the brief with tcb_context (interview), ask one short question at a time, then call tcb_submit with outputs { fields: { ${missing.map((m) => `${m}: ...`).join(', ')} } }`;
    }
    case 'talk_required':
      return `${String(data.step)} needs the owner to talk to it before it can finish`;
    case 'done':
      return `finished (${short(String(data.reason ?? ''))})`;
    default:
      return `${type} ${short(JSON.stringify(data))}`;
  }
}

/** A batch of informs as one line: "[tcb] WI-2 order export as CSV: a · b". */
export function informLine(item: Item, sentences: string[]): string {
  return `[tcb] WI-${item.id} ${item.title}: ${sentences.join(' · ')}`;
}
