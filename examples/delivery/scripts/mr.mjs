// Merge request records. `open` records an MR; `status` prints pass (merged), comments or closed.
// Real mode never talks to GitLab: settle the wait with `tc op <item> force <outcome>`.
import { fixture, item, lastRecord, mode, record } from './lib.mjs';

const cmd = process.argv[2];
if (cmd === 'open') {
  const prev = lastRecord('mr', (r) => r.action === 'open');
  const iid = prev?.iid ?? Math.floor(Math.random() * 900) + 100;
  record('mr', { action: 'open', iid, branch: process.env.TC_BRANCH });
  console.log(`MR !${iid} for ${item} (${process.env.TC_BRANCH ?? 'no branch'})`);
} else if (cmd === 'status') {
  const s = mode === 'mock' ? fixture('mr', 'pass') : (lastRecord('mr', (r) => r.action === 'status')?.status ?? 'waiting');
  record('mr', { action: 'poll', status: s });
  console.log(s);
} else {
  console.error('usage: mr.mjs open|status');
  process.exit(2);
}
