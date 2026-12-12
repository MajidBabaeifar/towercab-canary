import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { parseLine } from '../src/engine/sources.ts';
import { tmpHome, until, wf } from './helpers.ts';

const WF = ['--disable-warning=ExperimentalWarning', 'src/cli/wf.ts'];
const run = (home: string, ...args: string[]) => spawnSync(process.execPath, [...WF, '--home', home, ...args], { encoding: 'utf8' });

test('cli: create line parses level, key and title', () => {
  const levels = ['a1', 'a2', 'a3', 'a4'];
  assert.deepEqual(parseLine('a2 PBE-65 orders paging', levels), { autonomy: 'a2', key: 'PBE-65', title: 'orders paging' });
  assert.deepEqual(parseLine('PBE-65 orders paging', levels), { key: 'PBE-65', title: 'orders paging' });
  assert.deepEqual(parseLine('a4 just a title', levels), { autonomy: 'a4', title: 'just a title' });
  assert.throws(() => parseLine('a3 PBE-1', levels), /a title is needed/);
});

test('cli: usage error exits 2', () => {
  const r = run(tmpHome(''), 'frobnicate');
  assert.equal(r.status, 2);
  assert.match(r.stderr, /unknown command 'frobnicate'/);
  assert.equal(run(tmpHome(''), 'op', 'WI-1', 'note').status, 2);
});

test('cli: no server exits 3', () => {
  const r = run(tmpHome(''), 'status');
  assert.equal(r.status, 3);
  assert.match(r.stderr, /no wf server is running/);
});

test('cli: serve, create, items and approve end to end', async () => {
  const home = tmpHome(
    wf(`actors:
  agent: { adapter: mock }
  s: { run: "true" }
stages:
  - { id: build, steps: [{ id: x, actor: s }] }
  - { id: review, gate: [{ approval: { id: G3 } }] }
`),
  );
  const server = spawn(process.execPath, [...WF, '--home', home, 'serve', '--port', '0', '--adapter-override', '*=mock', '--time-scale', '1000'], { stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  server.stdout.on('data', (d) => {
    out += d;
  });
  try {
    await until(() => /http:\/\/127\.0\.0\.1:\d+\/\?token=/.test(out), 10_000, 'serve URL');
    assert.equal(run(home, 'validate').status, 0);
    const c = run(home, 'create', '--line', 'a2 PBE-65 orders paging');
    assert.equal(c.status, 0, c.stderr);
    assert.match(c.stdout, /^WI-1 orders paging \(PBE-65\) → main\/build/);
    await until(() => /waits for your approval/.test(run(home, 'items').stdout), 10_000, 'approval');
    const items = run(home, '--json', 'items', '--section', 'your_move');
    assert.equal(JSON.parse(items.stdout)[0].key, 'WI-1');
    assert.equal(run(home, 'approve', 'WI-1').status, 0);
    await until(() => /done/.test(run(home, 'items').stdout), 10_000, 'done');
    const show = run(home, 'show', '1');
    assert.match(show.stdout, /status done/);
    assert.match(run(home, 'log', 'WI-1').stdout, /decided .*"choice":"approve"/);
    assert.equal(run(home, 'op', 'WI-1', 'resume', '--reason', 'x').status, 1);
  } finally {
    server.kill('SIGTERM');
    await new Promise((r) => server.once('exit', r));
  }
});
