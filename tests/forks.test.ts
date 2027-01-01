import assert from "node:assert/strict";
import { test } from "node:test";
import { withForks } from "../src/forks";
import type { App } from "../src/types";

const original = {
  id: "css-loader",
  name: "CSS Loader",
  repo: "DeckThemes/SDH-CssLoader",
  installedVersion: "2.1.4-rust.3",
  identityUnverified: true,
  uninstallName: "CSS Loader",
  declaredRepo: "beallio/sdh-cssloader",
} as App;

test("an installed fork gets a card of its own", async () => {
  const [before, fork] = await withForks([original], async () => "beallio/SDH-CssLoader");
  assert.equal(before.installedElsewhere, true);
  assert.equal(fork.repo, "beallio/SDH-CssLoader");
  assert.equal(fork.installedVersion, "2.1.4-rust.3");
  // A normal card: named like the original, and updatable by the name Decky knows the copy by.
  assert.equal(fork.name, "CSS Loader");
  assert.equal(fork.identityUnverified, false);
  assert.equal(fork.pluginName, "CSS Loader");
});

test("a repository that is no fork, or can't be checked, changes nothing", async () => {
  assert.deepEqual(await withForks([original], async () => null), [original]);
  assert.deepEqual(await withForks([original], () => Promise.reject(new Error("rate limit"))), [original]);
});
