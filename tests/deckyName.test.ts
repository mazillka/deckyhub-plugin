import assert from "node:assert/strict";
import { test } from "node:test";
import { deckyName } from "../src/deckyName.ts";

// A lookup that records the repos it was asked about.
const lookup = (found: string | null) => {
  const asked: string[] = [];
  const read = async (repo: string) => {
    asked.push(repo);
    return found;
  };
  return { asked, read };
};

test("a name of its own is handed to Decky as it is, without reading plugin.json", async () => {
  const { asked, read } = lookup("Other");
  assert.equal(await deckyName("owner/repo", "Plugin Name", read), "Plugin Name");
  assert.deepEqual(asked, []);
});

test("a repo the user added (its name is the repo) gets the name from its plugin.json", async () => {
  const { asked, read } = lookup("Plugin Name");
  assert.equal(await deckyName("owner/repo", "owner/repo", read), "Plugin Name");
  assert.deepEqual(asked, ["owner/repo"]);
});

test("without a readable plugin.json the repo name is still handed over", async () => {
  const { read } = lookup(null);
  assert.equal(await deckyName("owner/repo", "owner/repo", read), "owner/repo");
});
