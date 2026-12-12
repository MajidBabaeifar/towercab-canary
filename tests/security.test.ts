import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadWorkflowText } from '../src/config/load.ts';
import { filterEnv } from '../src/sessions.ts';
import { tmpHome, wf } from './helpers.ts';

test('security: env deny filters secrets', () => {
  const out = filterEnv({ PATH: '/bin', GITHUB_TOKEN: 'x', MY_SECRET: 'y', DB_PASSWORD: 'z', OPENAI_API_KEY: 'k', AWS_REGION: 'eu', HOME: '/h' }, ['*TOKEN*', '*SECRET*', '*PASSWORD*', '*_KEY', 'AWS_*']);
  assert.deepEqual(Object.keys(out).sort(), ['HOME', 'PATH']);
});

test('security: unsafe agent args are refused', () => {
  const y = wf(`actors:
  agent: { adapter: claude, args: [--dangerously-skip-permissions] }
stages: [{ id: a }]
`);
  const r = loadWorkflowText(y, tmpHome(''));
  assert.ok(r.diagnostics.some((d) => d.code === 'E109'));
  const allowed = loadWorkflowText(y.replace('defaults:', 'security: { unsafe_agent_args: allow }\ndefaults:'), tmpHome(''));
  assert.ok(!allowed.diagnostics.some((d) => d.code === 'E109'));
});

test('security: claude sessions start in pre-trusted workspaces', async () => {
  const { mkdtempSync, readFileSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { ownedByWf, trustFolder } = await import('../src/claude-trust.ts');
  const { boot, until } = await import('./helpers.ts');
  const cfgDir = mkdtempSync(join(tmpdir(), 'wf-claude-cfg-'));
  const file = join(cfgDir, '.claude.json');
  writeFileSync(file, JSON.stringify({ theme: 'dark', projects: { '/elsewhere': { hasTrustDialogAccepted: false, lastCost: 1 } } }));
  const prev = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = cfgDir;
  // a stand-in for the claude CLI: `sh -c "sleep 30"` ignores the flags wf adds
  const home = tmpHome(
    wf(`actors:
  agent: { adapter: claude, command: [sh, -c, "sleep 30"] }
stages: [{ id: a, gate: [{ approval: { id: G } }] }]
`),
  );
  const b = await boot(home, { mock: false });
  try {
    const it = b.e.create({ title: 'trusted' });
    await until(() => (JSON.parse(readFileSync(file, 'utf8')).projects[it.workspace as string] ?? {}).hasTrustDialogAccepted === true, 8000, 'trust entry');
    await until(() => JSON.parse(readFileSync(file, 'utf8')).projects[home]?.hasTrustDialogAccepted === true, 8000, 'home (global agent) trusted');
    const cfg = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal(cfg.theme, 'dark');
    assert.deepEqual(cfg.projects['/elsewhere'], { hasTrustDialogAccepted: false, lastCost: 1 });
  } finally {
    await b.close();
    if (prev === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = prev;
  }
  assert.equal(ownedByWf(home, join(home, 'run', 'ws', 'WI-1')), true);
  assert.equal(ownedByWf(home, '/home/someone/project'), false);
  assert.equal(ownedByWf(home, join(home, 'run', 'ws')), false);
  // an unreadable config is never overwritten
  writeFileSync(file, '{ broken');
  assert.equal(trustFolder('/x', file), false);
  assert.equal(readFileSync(file, 'utf8'), '{ broken');
});

test('security: agents do not inherit a parent Claude Code session', async () => {
  const { dropParentClaudeEnv } = await import('../src/engine/engine.ts');
  const inside = dropParentClaudeEnv({ CLAUDECODE: '1', CLAUDE_CODE_CHILD_SESSION: '1', CLAUDE_CODE_MESSAGING_SOCKET: '/s', CLAUDE_PID: '9', CLAUDE_CONFIG_DIR: '/c', CLAUDE_CODE_USE_BEDROCK: '1', PATH: '/bin' });
  assert.deepEqual(Object.keys(inside).sort(), ['CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CONFIG_DIR', 'PATH']);
  const outside = dropParentClaudeEnv({ CLAUDE_CODE_MAX_OUTPUT_TOKENS: '9', PATH: '/bin' });
  assert.deepEqual(Object.keys(outside).sort(), ['CLAUDE_CODE_MAX_OUTPUT_TOKENS', 'PATH']);
});
