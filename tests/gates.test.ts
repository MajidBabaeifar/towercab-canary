import { expect, test } from "vitest";
import { needsOwner } from "../src/types.ts";

test("aN stops at gate N", () => {
  // a1 stops at gate 1; a2 passes gate 1 and stops at 2; a3 stops at 3; a4 never stops.
  expect([1, 2, 3].map((g) => needsOwner(g, 1))).toEqual([true, true, true]);
  expect([1, 2, 3].map((g) => needsOwner(g, 2))).toEqual([false, true, true]);
  expect([1, 2, 3].map((g) => needsOwner(g, 3))).toEqual([false, false, true]);
  expect([1, 2, 3].map((g) => needsOwner(g, 4))).toEqual([false, false, false]);
});
