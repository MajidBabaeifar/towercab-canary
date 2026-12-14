// Prints `pass` or `red` once the checks of this branch's pull request finish; nothing while they run.
import { execFileSync } from 'node:child_process';

const branch = process.env.TCB_BRANCH;
const cwd = process.env.TCB_WORKSPACE || undefined;
let checks;
try {
  checks = JSON.parse(execFileSync('gh', ['pr', 'checks', branch, '--json', 'bucket'], { cwd, encoding: 'utf8' }));
} catch (e) {
  // gh exits 8 while checks are pending; other failures (no PR yet) are retried by the next poll
  if (e.status === 8) process.exit(0);
  process.exit(1);
}
if (checks.some((c) => c.bucket === 'fail' || c.bucket === 'cancel')) console.log('red');
else if (checks.every((c) => c.bucket === 'pass' || c.bucket === 'skipping')) console.log('pass');
