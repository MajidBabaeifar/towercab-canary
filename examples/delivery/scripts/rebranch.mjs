// Record that the item restarts from a fresh view of the base branch. wf never fetches or commits.
import { item, record } from './lib.mjs';

record('rebranch', { branch: process.env.WF_BRANCH, base: process.env.WF_BASE_BRANCH });
console.log(`${item}: rebranch recorded`);
