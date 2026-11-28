// Run with `pnpm run test:frontend` (Node's built-in runner strips the types).
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  compareVersions,
  displayVersion,
  inChannel,
  installedRelease,
  releaseVersion,
  storeAllows,
  storeRule,
} from "../src/version.ts";

test("release numbers compare numerically, not as text", () => {
  assert.equal(compareVersions("1.10.0", "1.9.0"), 1);
  assert.equal(compareVersions("v2.0", "2.0.0"), 0);
  assert.equal(compareVersions("plugin-v1.2.3", "1.2.4"), -1);
});

test("a final release outranks its own pre-releases", () => {
  assert.equal(compareVersions("1.0.3", "1.0.3-rc.9"), 1);
  assert.equal(compareVersions("1.0.3-rc.9", "1.0.3"), -1);
});

test("pre-release suffixes compare by label, then number", () => {
  assert.equal(compareVersions("1.0.0-rc.10", "1.0.0-rc.9"), 1);
  assert.equal(compareVersions("1.0.0-rc10", "1.0.0-rc9"), 1);
  assert.equal(compareVersions("1.0.0-beta.1", "1.0.0-alpha.5"), 1);
  assert.equal(compareVersions("1.0.0-rc.1", "1.0.0-beta.9"), 1);
  assert.equal(compareVersions("1.0.0-rc.1", "1.0.0-rc"), 1);
  assert.equal(compareVersions("1.0.0-RC.2", "1.0.0-rc.2"), 0);
});

test("versions without a dotted number can't be compared", () => {
  assert.equal(compareVersions("nightly", "1.0.0"), null);
  assert.equal(compareVersions("1.0.0", "installed"), null);
});

test("displayVersion keeps the number and suffix only", () => {
  assert.equal(displayVersion("Release-0.7.5"), "v0.7.5");
  assert.equal(displayVersion("plugin-v1.4.0-beta.2"), "v1.4.0-beta.2");
  assert.equal(displayVersion("nightly"), "nightly");
});

test("the pre-release channel includes stable releases, the stable channel doesn't include pre-releases", () => {
  assert.equal(inChannel({ prerelease: false }, "prerelease"), true);
  assert.equal(inChannel({ prerelease: true }, "prerelease"), true);
  assert.equal(inChannel({ prerelease: false }, "stable"), true);
  assert.equal(inChannel({ prerelease: true }, "stable"), false);
});

test("a release installs as the version its ZIP reports, when the registry read it", () => {
  // LocalSend tags v0.45 but calls itself 0.4.5: installed 0.4.5 is that release, not an older one.
  assert.equal(compareVersions(releaseVersion({ tag: "v0.45", pluginVersion: "0.4.5" }), "0.4.5"), 0);
  assert.equal(compareVersions(releaseVersion({ tag: "v0.45", pluginVersion: "0.4.5" }), "0.4.4"), 1);
  // Without it (older releases, repos outside the index) the tag is all there is.
  assert.equal(releaseVersion({ tag: "v0.45" }), "v0.45");
  assert.equal(releaseVersion({ tag: "v0.45", pluginVersion: "" }), "v0.45");
});

test("the installed version's release, and which audit covers it", () => {
  const items = [
    { tag: "v2.1.0-rc.1", prerelease: true },
    { tag: "v2.0", pluginVersion: "2.0.0", prerelease: false },
    { tag: "v1.9.0", prerelease: false },
  ];
  assert.deepEqual(installedRelease(items, "2.1.0-rc.1"), { release: items[0], audit: "prerelease" });
  assert.deepEqual(installedRelease(items, "2.0.0"), { release: items[1], audit: "stable" });
  assert.deepEqual(installedRelease(items, "1.9.0"), { release: items[2], audit: undefined });
  assert.equal(installedRelease(items, "1.0.0"), undefined);
  assert.equal(installedRelease(items, null), undefined);
  assert.deepEqual(installedRelease([{ tag: "nightly", prerelease: false }], "nightly")?.audit, "stable");
});

test("a plugin the Decky store lists is the store's, except a version the store doesn't list", () => {
  const versions = ["0.1.7", "0.2.1"];
  // Not installed, or installed in a version the store lists: nothing to install from GitHub.
  assert.deepEqual(storeRule(versions, null), { blocked: true, latest: "0.2.1", newer: false });
  assert.deepEqual(storeRule(versions, "v0.1.7"), { blocked: true, latest: "0.2.1", newer: true });
  assert.equal(
    storeAllows({ storeRule: storeRule(versions, "0.2.1"), installedVersion: "0.2.1" }, { tag: "0.3.0" }),
    false,
  );
  assert.equal(storeAllows({ storeRule: storeRule(versions, null) }, { tag: "0.3.0" }), false);
  // A GitHub pre-release (Wine Cellar) moves forward from GitHub, never back or sideways.
  const copy = { storeRule: storeRule(versions, "0.2.2-rc.1"), installedVersion: "0.2.2-rc.1" };
  assert.deepEqual(copy.storeRule, { blocked: false, latest: "0.2.1", newer: false });
  assert.equal(storeAllows(copy, { tag: "0.2.2-rc.2" }), true);
  assert.equal(storeAllows(copy, { tag: "0.2.2-rc.1" }), false);
  assert.equal(storeAllows(copy, { tag: "0.2.1" }), false);
  // An unverified copy gets no exception; a plugin the store doesn't list has no rule.
  assert.equal(storeRule(versions, "9.9.9", true)?.blocked, true);
  assert.equal(storeRule(undefined, "0.2.1"), undefined);
  assert.equal(storeRule([], null), undefined);
  assert.equal(storeAllows({ installedVersion: "1.0.0" }, { tag: "0.9.0" }), true);
});
