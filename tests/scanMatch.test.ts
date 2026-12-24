import assert from "node:assert/strict";
import { test } from "node:test";
import { scanFacts, scanFor } from "../src/scanMatch.ts";
import type { Asset, VirusScan } from "../src/types.ts";

const hash = "ab".repeat(32);
const asset = { name: "P.zip", url: "https://example.com/P.zip", sha256: hash } as Asset;
const report = (sha256?: string) => ({ [asset.url]: { status: "clean", sha256 } as VirusScan });

test("a report for the same file is used, whatever the hash's letter case", () => {
  assert.equal(scanFor(report(hash.toUpperCase()), asset)?.status, "clean");
  assert.equal(scanFor(report(hash), asset)?.unverifiedMatch, undefined);
});

test("a report for a ZIP since replaced under the same name doesn't count", () => {
  assert.equal(scanFor(report("cd".repeat(32)), asset), null);
});

test("a match by name alone is kept but marked unverified", () => {
  assert.equal(scanFor(report(undefined), asset)?.unverifiedMatch, true);
  assert.equal(scanFor(report("not a hash"), asset)?.unverifiedMatch, true);
  assert.equal(scanFor(report(hash), { ...asset, sha256: undefined })?.unverifiedMatch, true);
});

test("no report, or no file, is no scan", () => {
  assert.equal(scanFor({}, asset), null);
  assert.equal(scanFor(report(hash), undefined), null);
});

test("reports that couldn't be read are unknown, never a ZIP without a report", () => {
  assert.deepEqual(scanFacts(null, asset), { scan: undefined, scanUnavailable: true });
  assert.deepEqual(scanFacts({}, asset), { scan: null, scanUnavailable: false });
});
