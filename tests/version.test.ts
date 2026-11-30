// Run with `pnpm run test:frontend` (Node's built-in runner strips the types).
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  compareVersions,
  displayVersion,
  inChannel,
  installedRelease,
  releaseVersion,
  chooseGithub,
  chooseStore,
  githubOffer,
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

test("the Decky store is the source of its plugins until the user picks GitHub for one", () => {
  const versions = ["0.1.7", "0.2.1"];
  // Whatever is installed, listed or not: DeckyHub installs nothing.
  for (const installed of [null, "0.2.1", "0.2.2-rc.1", "9.0.0"])
    assert.equal(storeRule(versions, installed)?.blocked, true);
  assert.deepEqual(storeRule(versions, "v0.1.7"), { blocked: true, latest: "0.2.1", newer: true });
  // The choice lifts it for an installed, verified copy only, and forward only.
  assert.equal(storeRule(versions, null, false, "github")?.blocked, true);
  assert.equal(storeRule(versions, "0.2.1", true, "github")?.blocked, true);
  const chosen = { storeRule: storeRule(versions, "0.2.1", false, "github"), installedVersion: "0.2.1" };
  assert.equal(storeAllows(chosen, { tag: "0.3.0" }), true);
  assert.equal(storeAllows(chosen, { tag: "0.2.1" }), false);
  assert.equal(storeAllows(chosen, { tag: "0.1.7" }), false);
  assert.equal(storeRule(undefined, "0.2.1", false, "github"), undefined);
  assert.equal(storeAllows({ installedVersion: "1.0.0" }, { tag: "0.9.0" }), true);
});

test("a registry's store listing makes the store the source even with no version list", () => {
  assert.deepEqual(storeRule(undefined, "1.0.0", false, undefined, true), { blocked: true, latest: "", newer: false });
  // Nothing to compare a GitHub release with, so none is offered.
  const releases = [{ tag: "2.0.0", prerelease: false }];
  assert.equal(
    githubOffer(storeRule(undefined, "1.0.0", false, undefined, true), "1.0.0", releases, "stable"),
    undefined,
  );
  assert.equal(storeRule(undefined, "1.0.0", false, "github", true)?.blocked, false);
});

test("GitHub is offered only above the store and the installed copy, and pre-releases only on a chosen channel", () => {
  const rule = storeRule(["0.2.1"], "0.2.1");
  const rc = [{ tag: "0.2.2-rc.1", prerelease: true }];
  // Wine Cellar (plugin issue 575): a test pre-release isn't offered on the stable channel.
  assert.equal(githubOffer(rule, "0.2.1", rc, "stable"), undefined);
  assert.equal(githubOffer(rule, "0.2.1", rc, "prerelease")?.tag, "0.2.2-rc.1");
  assert.equal(githubOffer(rule, "0.2.1", [{ tag: "0.2.1", prerelease: false }], "stable"), undefined);
  assert.equal(githubOffer(rule, "0.2.1", [{ tag: "0.3.0", prerelease: false }], "stable")?.tag, "0.3.0");
  assert.equal(githubOffer(rule, null, [{ tag: "0.3.0", prerelease: false }], "stable"), undefined);
  assert.equal(
    githubOffer(storeRule(["0.2.1"], "0.4.0"), "0.4.0", [{ tag: "0.3.0", prerelease: false }], "stable"),
    undefined,
  );
  // Once GitHub is chosen there is nothing to offer: it is simply the update.
  assert.equal(
    githubOffer(
      storeRule(["0.2.1"], "0.2.1", false, "github"),
      "0.2.1",
      [{ tag: "0.3.0", prerelease: false }],
      "stable",
    ),
    undefined,
  );
});

test("choosing a source can be undone, and going back stops the telling", () => {
  assert.deepEqual(chooseGithub({ channel: "stable", storeKeep: true }), { channel: "stable", storeSource: "github" });
  assert.deepEqual(chooseStore({ channel: "stable", storeSource: "github" as const }), {
    channel: "stable",
    storeKeep: true,
  });
});
