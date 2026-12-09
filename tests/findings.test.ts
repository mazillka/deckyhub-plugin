import { strict as assert } from "node:assert";
import { test } from "node:test";
import { collectFindings, scanAccent, type FindingsInput } from "../src/findings.ts";

const none: FindingsInput = {
  warnings: [],
  sourceMismatch: false,
  scan: "clean",
  root: false,
  prereleaseOnly: false,
  stale: false,
};
const labels = (input: Partial<FindingsInput>) => collectFindings({ ...none, ...input }).findings.map((f) => f.label);

test("nothing found: an empty list, and the ZIP counts as scanned", () => {
  assert.deepEqual(collectFindings(none), { findings: [], scanned: true });
});

test("a ZIP without a scan report is reported as not scanned, not as clean", () => {
  assert.deepEqual(collectFindings({ ...none, scan: null }), { findings: [], scanned: false });
});

test("a scan nobody looked up is unknown: neither scanned nor not scanned", () => {
  assert.deepEqual(collectFindings({ ...none, scan: undefined }), { findings: [], scanned: undefined });
});

test("each fact is listed with what explains it, and there is no verdict or score", () => {
  const result = collectFindings({ ...none, scan: "infected", warnings: ["persistence"], root: true });
  assert.deepEqual(Object.keys(result), ["findings", "scanned"]);
  assert.deepEqual(
    result.findings.map((f) => [f.label, f.hint]),
    [
      ["appcard.warning.persistence", "appcard.warning.persistence.hint"],
      ["appcard.scan.infected", "appcard.scan.infected.hint"],
      ["appcard.runsAsRoot", "appcard.runsAsRootHint"],
    ],
  );
});

test("the colours match the badges: blocked, not-in-source and a threat are red, the rest amber", () => {
  const tones = (input: Partial<FindingsInput>) => collectFindings({ ...none, ...input }).findings.map((f) => f.tone);
  assert.deepEqual(tones({ warnings: ["blocked", "obfuscated"] }), ["danger", "caution"]);
  assert.deepEqual(tones({ warnings: ["not-in-source"] }), ["danger"]);
  assert.deepEqual(tones({ sourceMismatch: true }), ["danger"]);
  assert.deepEqual(tones({ scan: "infected" }), ["danger"]);
  assert.deepEqual(tones({ scan: "partial", root: true, prereleaseOnly: true, stale: true }), [
    "caution",
    "caution",
    "caution",
    "caution",
  ]);
});

test("a source mismatch the audit already warned about is listed once", () => {
  assert.deepEqual(labels({ warnings: ["not-in-source"], sourceMismatch: true }), ["appcard.warning.not-in-source"]);
});

test("a warning with no scan is listed and the ZIP is still reported as not scanned", () => {
  const result = collectFindings({ ...none, scan: null, warnings: ["vulnerable"] });
  assert.deepEqual(
    result.findings.map((f) => f.label),
    ["appcard.warning.vulnerable"],
  );
  assert.equal(result.scanned, false);
});

test("the scan box is green only once all four scanners reported and none flagged the ZIP", () => {
  const two = { verdicts: ["clean", "clean"], external: [], hasReport: true };
  // ClamAV and YARA alone are two clean reports out of four: not green.
  assert.equal(scanAccent(two), "partial");
  assert.equal(scanAccent({ ...two, external: [false] }), "partial");
  assert.equal(scanAccent({ ...two, external: [false, false] }), "clean");
  // Any scanner flagging it wins, whatever else is missing.
  assert.equal(scanAccent({ ...two, external: [true] }), "infected");
  assert.equal(scanAccent({ verdicts: ["clean", "infected"], external: [], hasReport: true }), "infected");
  // A scan that couldn't finish is partial; a ZIP with nothing at all is neutral.
  assert.equal(scanAccent({ verdicts: ["incomplete", "clean"], external: [false, false], hasReport: true }), "partial");
  assert.equal(scanAccent({ verdicts: [], external: [], hasReport: true }), "partial");
  assert.equal(scanAccent({ verdicts: [], external: [], hasReport: false }), "none");
});

test("a deprecated plugin is listed with why, and a reason this release doesn't know says nothing", () => {
  const hint = (deprecated: string) =>
    collectFindings({ ...none, deprecated }).findings.find((f) => f.label === "appcard.deprecated")?.hint;
  assert.equal(hint("archived"), "appcard.deprecated.archivedHint");
  assert.equal(hint("author"), "appcard.deprecated.authorHint");
  assert.equal(hint("registry"), "appcard.deprecated.registryHint");
  assert.equal(hint("something-new"), undefined);
});

test("a self-updater is listed with how it updates, and says more when it also runs as root", () => {
  const hint = (selfUpdate: string, root = false) =>
    collectFindings({ ...none, selfUpdate, root }).findings.find((f) => f.label === "appcard.selfUpdate")?.hint;
  assert.equal(hint("own"), "appcard.selfUpdate.ownHint");
  assert.equal(hint("own", true), "appcard.selfUpdate.ownRootHint");
  assert.equal(hint("decky", true), "appcard.selfUpdate.deckyHint");
  // A method this release doesn't know, or none, says nothing.
  assert.equal(hint("something-new"), undefined);
  assert.deepEqual(labels({}), []);
});
