import assert from "node:assert/strict";
import { test } from "node:test";
import { batchUpdatesOf, matchesFilters } from "../src/discover.ts";
import type { App, Asset } from "../src/types.ts";

const all = { query: "", installed: "All", category: "" };
const app = (extra: Partial<App>) =>
  ({ name: "Tool", repo: "owner/tool", category: "Utility", description: "Does Things", ...extra }) as App;

test("the search looks in the name, repository, category and description, ignoring case", () => {
  for (const query of ["tool", "OWNER/", "utility", "things"])
    assert.equal(matchesFilters(app({}), { ...all, query }), true, query);
  assert.equal(matchesFilters(app({}), { ...all, query: "missing" }), false);
  assert.equal(matchesFilters(app({ description: undefined }), { ...all, query: "undefined" }), false);
});

test("Installed counts only the card that owns the installed copy", () => {
  const installed = { ...all, installed: "Installed" };
  assert.equal(matchesFilters(app({ installedVersion: "1.0" }), installed), true);
  assert.equal(
    matchesFilters(app({ installedVersion: "1.0", installedElsewhere: true } as Partial<App>), installed),
    false,
  );
  assert.equal(matchesFilters(app({}), installed), false);
  assert.equal(matchesFilters(app({}), { ...all, installed: "Not installed" }), true);
  assert.equal(matchesFilters(app({}), { ...all, category: "Games" }), false);
});

const assets = [{ name: "P.zip", url: "https://example.com/P.zip" } as Asset];
const update = (pluginName: string) =>
  app({ pluginName, installedVersion: "1.0.0", latestVersion: "v2.0.0", updateAvailable: true, assets });

test("Update all takes the plugins with an update that Decky Loader can update in place", () => {
  const shown = [update("A"), update("Unifideck"), app({ pluginName: "C", installedVersion: "1.0.0", assets })];
  assert.deepEqual(batchUpdatesOf(shown, "updates", []), [
    { asset: assets[0], repo: "owner/tool", name: "A", version: "v2.0.0" },
  ]);
});

test("Update all is only on the Updates page, and not when its button is hidden", () => {
  assert.deepEqual(batchUpdatesOf([update("A")], "discover", []), []);
  assert.deepEqual(batchUpdatesOf([update("A")], "updates", ["update"]), []);
});
