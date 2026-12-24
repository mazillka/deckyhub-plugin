import assert from "node:assert/strict";
import { test } from "node:test";
import { sortPending } from "../src/pendingInstalls.ts";
import type { App } from "../src/types.ts";

const app = (repo: string, installedVersion?: string) => ({ repo, installedVersion }) as App;

test("only listed picks that aren't installed are offered", () => {
  const { wanted, settled } = sortPending(["O/New", "o/there"], [app("o/new"), app("o/there", "1.0")]);
  assert.deepEqual(
    wanted.map(({ repo }) => repo),
    ["o/new"],
  );
  assert.equal(settled, false);
});

test("the saved picks are settled only once every one of them is installed", () => {
  assert.equal(sortPending(["o/a"], [app("o/a", "1.0")]).settled, true);
  // Nothing came back, or the plugin list isn't loaded: the user's picks must not be thrown away.
  assert.equal(sortPending([], []).settled, false);
  assert.equal(sortPending(["o/a"], []).settled, false);
});
