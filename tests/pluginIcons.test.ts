import assert from "node:assert/strict";
import { test } from "node:test";
import { pluginIcons } from "../src/pluginIcons";

const base = "https://raw.githubusercontent.com/mazillka/deckyhub-registry/refs/heads/";

test("icons stay on the branch serving the index and distinguish same-name forks", () => {
  for (const branch of ["main", "develop"]) {
    const dir = base + branch + "/registry/";
    const icons = pluginIcons(["owner/plugin", "fork/plugin"], dir + "icons.json");
    assert.equal(icons?.get("owner/plugin"), dir + "icons/owner/plugin.png");
    assert.equal(icons?.get("fork/plugin"), dir + "icons/fork/plugin.png");
    assert.equal(icons?.get("other/plugin"), undefined);
  }
});

test("an unavailable list, remote URLs and invalid paths cannot supply icon sources", () => {
  const url = base + "main/registry/icons.json";
  assert.equal(pluginIcons({}, url), null);
  const invalid = [
    null,
    {},
    "",
    "https://other.example/icon",
    "//other.example",
    "a/../b",
    "../x",
    "a/..",
    "a/.",
    "a/%2e%2e",
    "a/icon?x",
    "a/p#x",
  ];
  assert.equal(pluginIcons(invalid, url)?.size, 0);
});
