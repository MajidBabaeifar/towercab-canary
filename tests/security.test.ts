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
