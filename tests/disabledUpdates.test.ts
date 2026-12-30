import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import type { App } from "../src/types";

// hydrate() with Decky's API stubbed: nothing is fetched, the releases come from the cache.
registerHooks({
  resolve: (specifier, context, next) =>
    specifier === "@decky/api"
      ? {
          url: "data:text/javascript,export const callable=()=>async()=>({});export const toaster={toast(){}};export const fetchNoCors=async()=>({ok:false,status:404,json:async()=>({}),text:async()=>''})",
          shortCircuit: true,
        }
      : next(specifier, context),
});
const release = {
  tag: "v2.0.0",
  prerelease: false,
  publishedAt: null,
  url: "",
  assets: [{ name: "plugin.zip", size: 1, url: "https://example.com/plugin.zip", digest: `sha256:${"a".repeat(64)}` }],
};
const stored: Record<string, string> = {
  "deckyhub-releases:o/r": JSON.stringify({ at: Date.now(), data: [release] }),
};
Object.assign(globalThis, {
  localStorage: {
    getItem: (key: string) => stored[key] ?? null,
    setItem: () => undefined,
    removeItem: () => undefined,
  },
});
const { hydrate } = await import("../src/releases");

test("a plugin switched off in Decky has no update until it's switched on again", async () => {
  const app = {
    id: "p",
    name: "P",
    repo: "o/r",
    pluginName: "P",
    installedVersion: "1.0.0",
    asset: { include: [], exclude: [] },
    assets: [],
  } as unknown as App;
  assert.equal((await hydrate(app, false)).updateAvailable, true);
  const off = await hydrate({ ...app, pluginDisabled: true }, false);
  assert.equal(off.updateAvailable, null);
  assert.equal(off.latestVersion, "v2.0.0");
});
