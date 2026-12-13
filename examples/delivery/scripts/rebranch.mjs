// Record that the item restarts from a fresh view of the base branch. tc never fetches or commits.
import { item, record } from './lib.mjs';

record('rebranch', { branch: process.env.TC_BRANCH, base: process.env.TC_BASE_BRANCH });
console.log(`${item}: rebranch recorded`);
