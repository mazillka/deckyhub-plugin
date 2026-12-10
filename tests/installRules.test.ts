import assert from "node:assert/strict";
import { test } from "node:test";
import {
  installAction,
  needsFreshInstall,
  PLUGIN_INSTALL_TYPE as TYPE,
  resolveDeckyHubInstallType,
} from "../src/installRules.ts";
import type { App, Asset } from "../src/types.ts";

const assets = [{ name: "P.zip", url: "https://example.com/P.zip" } as Asset];
const installed = { name: "P", pluginName: "P Plugin", installedVersion: "1.2.0" } as App;
const notInstalled = { name: "P", detect: { type: "decky-plugin", names: ["P Plugin"] } } as App;

test("newer is an update, older a downgrade, the same a reinstall", () => {
  assert.equal(resolveDeckyHubInstallType("1.3.0", "1.2.0"), TYPE.UPDATE);
  assert.equal(resolveDeckyHubInstallType("1.1.0", "1.2.0"), TYPE.DOWNGRADE);
  assert.equal(resolveDeckyHubInstallType("v1.2.0", "1.2.0"), TYPE.REINSTALL);
});

test("an installed plugin is addressed by its installed name", () => {
  assert.deepEqual(installAction(installed, { tag: "v1.3.0", assets }), { type: TYPE.UPDATE, name: "P Plugin" });
  // The plugin's own version beats the tag.
  assert.deepEqual(installAction(installed, { tag: "v9", pluginVersion: "1.0.0", assets }), {
    type: TYPE.DOWNGRADE,
    name: "P Plugin",
  });
});

test("a registry Decky plugin that isn't installed is installed under its manifest name", () => {
  assert.deepEqual(installAction(notInstalled, { tag: "v1.0.0", assets }), { type: TYPE.INSTALL, name: "P Plugin" });
  assert.equal(installAction({ name: "P", detect: { type: "path" } } as App, { tag: "v1.0.0", assets }), null);
});

test("nothing to hand over: no ZIP, an unverified identity, or a store rule that says no", () => {
  assert.equal(installAction(installed, { tag: "v1.3.0", assets: [] }), null);
  assert.equal(installAction({ ...installed, identityUnverified: true }, { tag: "v1.3.0", assets }), null);
  assert.equal(installAction({ ...installed, storeRule: { blocked: true } } as App, { tag: "v1.3.0", assets }), null);
  // The store only offers newer versions.
  assert.equal(installAction({ ...installed, storeRule: {} } as App, { tag: "v1.2.0", assets }), null);
});

test("only Unifideck's updates go through a fresh install", () => {
  assert.equal(needsFreshInstall("Unifideck", TYPE.UPDATE), true);
  assert.equal(needsFreshInstall("Unifideck", TYPE.REINSTALL), true);
  assert.equal(needsFreshInstall("Unifideck", TYPE.INSTALL), false);
  assert.equal(needsFreshInstall("P Plugin", TYPE.UPDATE), false);
});
