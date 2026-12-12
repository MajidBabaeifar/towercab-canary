import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadSource } from '../src/engine/sources.ts';
import { boot, tmpHome } from './helpers.ts';

const YAML = `version: 2
name: t
sources:
  manual: { kind: manual, autonomy_from: { label: '^ai-(a[1-4])$' } }
  fx:
    kind: mock
    path: fx/*.yaml
    autonomy_from: { field: level }
    require_autonomy: true
    accept: "item.state == 'ready'"
    accept_reason: only ready items
    defaults: { labels: [from-fx], priority: 2 }
actors:
  agent: { adapter: mock }
  hold: { run: "sleep 30" }
defaults: { session: { context: fresh }, workspace: none }
coordinator: { actor: agent }
global: { actor: agent }
stages: [{ id: a, steps: [{ id: x, actor: hold }] }]
`;
const FILES = {
  'fx/1.yaml': 'ref: T-1\ntitle: first\nstate: ready\nlevel: a2\n',
  'fx/2.yaml': '- { ref: T-2, title: second, state: ready, level: a4 }\n- { ref: T-3, title: third, state: draft, level: a1 }\n- { ref: T-4, title: fourth, state: ready }\n',
};

test('sources: mock source loads fixtures', async () => {
  const b = await boot(tmpHome(YAML, FILES), { hub: false });
  try {
    const r = await loadSource(b.e, 'fx');
    assert.deepEqual(r.created.map((c) => c.name), ['first (T-1)', 'second (T-2)']);
    const it = b.e.mustItem(r.created[0].id);
    assert.equal(it.source_ref, 'T-1');
    assert.deepEqual(it.labels, ['from-fx']);
    assert.equal(it.fields.priority, 2);
    assert.equal(it.fields.state, 'ready');
    await assert.rejects(loadSource(b.e, 'manual'), /manual source/);
  } finally {
    await b.close();
  }
});

test('sources: accept refuses with the reason', async () => {
  const b = await boot(tmpHome(YAML, FILES), { hub: false });
  try {
    const r = await loadSource(b.e, 'fx');
    assert.deepEqual(r.refused, [
      { ref: 'T-3', reason: 'only ready items' },
      { ref: 'T-4', reason: 'only ready items' },
    ]);
  } finally {
    await b.close();
  }
});

test('sources: autonomy from a label', async () => {
  const b = await boot(tmpHome(YAML, FILES), { hub: false });
  try {
    assert.equal(b.e.create({ title: 'x', labels: ['bug', 'ai-a3'] }).autonomy, 'a3');
    assert.equal(b.e.create({ title: 'y' }).autonomy, 'a1');
    const r = await loadSource(b.e, 'fx');
    assert.equal(b.e.mustItem(r.created[1].id).autonomy, 'a4');
  } finally {
    await b.close();
  }
});
