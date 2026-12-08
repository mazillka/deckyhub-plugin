// Run with `pnpm run test:frontend` (Node's built-in runner strips the types).
import assert from "node:assert/strict";
import { test } from "node:test";
import { textKey } from "../src/textKey.ts";

test("a text's key is the start of its SHA-256, as the registry's translate.py makes it", async () => {
  assert.equal(await textKey("abc"), "ba7816bf8f01cfea");
  // UTF-8 bytes, not UTF-16 code units.
  assert.equal(await textKey("Перекладач ✓"), "a26b05daa6869b3b");
});
