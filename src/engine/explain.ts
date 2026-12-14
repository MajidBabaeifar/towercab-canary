// Plain-language context for people (UI-4, UI-8, AGT-3): why an item is where it is, what a
// choice leads to, and informs as sentences instead of JSON.

import type { Edge, Workflow } from '../config/types.ts';
import type { Item, Store, StepRun } from '../store.ts';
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
  return { from, fromTitle: from ? stageTitle(wf, from) : null, outcome, reason, text: runText(deciding), question: q ? String(q.prompt) : null };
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
      return `${String(data.from)} asks: "${short(String(data.question ?? ''))}". Answer with tcb_message to "${String(data.from)}"`;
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
