import { test } from "node:test";
import { strict as assert } from "node:assert";
import { independentAuditOf } from "../src/independentAudit.ts";
import { installWarnings } from "../src/types.ts";

const audit = {
  result: "complete",
  root: false,
  findings: [{ rule: "no-tls-check", path: "main.py", line: 3 }],
  scannedAt: "2026-11-10T12:00:00Z",
};
const scan = { result: "clean", audit };
test("accepts a verified audit and rejects unverified or malformed data", () => {
  assert.deepEqual(independentAuditOf(scan), audit);
  assert.equal(independentAuditOf({ ...scan, unverifiedMatch: true }), null);
  assert.equal(independentAuditOf({ ...scan, audit: { ...audit, root: "false" } }), null);
  assert.equal(
    independentAuditOf({ ...scan, audit: { ...audit, findings: [{ ...audit.findings[0], line: 0 }] } }),
    null,
  );
  const future = independentAuditOf({
    ...scan,
    audit: { ...audit, findings: [{ ...audit.findings[0], rule: "unknown" }] },
  });
  assert.equal(future?.result, "incomplete");
  assert.equal(future?.root, false);
});

test("optional checks are independently validated", () => {
  const source = { result: "complete", findings: [{ rule: "source_file_differs", path: "main.py" }] };
  const dependencies = {
    result: "incomplete",
    packages: [],
    findings: [],
    issues: [],
    binaries: [{ path: "tool", size: 12, format: "ELF" }],
  };
  const result = independentAuditOf({ ...scan, audit: { ...audit, source, dependencies } } as never);
  assert.deepEqual(result?.source, source);
  assert.deepEqual(result?.dependencies, dependencies);
  const bad = independentAuditOf({
    ...scan,
    audit: {
      ...audit,
      source: { ...source, findings: [{ path: "x" }] },
      dependencies: { ...dependencies, binaries: [{ size: -1 }] },
    },
  } as never);
  assert.equal(bad?.source, undefined);
  assert.equal(bad?.dependencies?.binaries, undefined);
  assert.equal(bad?.root, audit.root);
});

test("preserves source tag and identified package evidence", () => {
  const source = { result: "incomplete", findings: [], tag: "v1.0" };
  const dependencies = {
    result: "error",
    packages: [{ ecosystem: "PyPI", name: "example", version: "1.0", source: "requirements.txt" }],
    findings: [],
    issues: ["unavailable"],
  };
  const result = independentAuditOf({ ...scan, audit: { ...audit, source, dependencies } } as never);
  assert.equal(result?.source?.tag, "v1.0");
  assert.deepEqual(result?.dependencies?.packages, dependencies.packages);
  const malformed = independentAuditOf({
    ...scan,
    audit: {
      ...audit,
      source,
      dependencies: { ...dependencies, packages: [{ ...dependencies.packages[0], source: 3 }] },
    },
  } as never);
  assert.equal(malformed?.dependencies, undefined);
  assert.equal(malformed?.source?.tag, "v1.0");
});

test("release-specific warnings follow the hydrated asset, not the channel preference", () => {
  const app = {
    channel: "prerelease",
    latestPrerelease: false,
    stats: { warnings: ["blocked"], prereleaseWarnings: ["not-in-source"] },
  };
  assert.deepEqual(installWarnings(app as never), ["blocked"]);
  assert.deepEqual(installWarnings({ ...app, latestPrerelease: true } as never), ["not-in-source"]);
  assert.deepEqual(installWarnings(app as never, false), ["blocked"]);
  assert.deepEqual(installWarnings(app as never, true), ["not-in-source"]);
});

test("prerelease-only and unknown releases preserve the applicable warning coverage", () => {
  const prereleaseOnly = {
    channel: "prerelease",
    prereleaseOnly: true,
    latestPrerelease: true,
    stats: { warnings: ["blocked"] },
  };
  assert.deepEqual(installWarnings(prereleaseOnly as never), ["blocked"]);
  const unknown = {
    channel: "prerelease",
    stats: { warnings: ["blocked"], prereleaseWarnings: ["not-in-source"] },
  };
  assert.deepEqual(installWarnings(unknown as never), ["blocked", "not-in-source"]);
});

test("the attestation, hosts and outside paths are validated on their own", () => {
  const provenance = {
    result: "verified",
    workflow: ".github/workflows/release.yml",
    ref: "refs/tags/v1",
    run: "https://github.com/o/p/actions/runs/1",
  };
  const hosts = [{ host: "api.steamgriddb.com", path: "main.py", line: 4 }];
  const outside = [{ target: "/etc/udev/rules.d/99-x.rules", path: "install.sh", line: 2 }];
  const good = independentAuditOf({ ...scan, audit: { ...audit, provenance, hosts, outside } } as never);
  assert.deepEqual([good?.provenance, good?.hosts, good?.outside], [provenance, hosts, outside]);
  const bad = independentAuditOf({
    ...scan,
    audit: {
      ...audit,
      provenance: { result: "verified", run: "javascript:alert(1)" },
      hosts: [{ host: "x.org", path: "main.py", line: 0 }],
      outside: "not a list",
    },
  } as never);
  assert.equal(bad?.result, "complete", "a malformed optional part doesn't change the rest");
  assert.deepEqual([bad?.provenance, bad?.hosts, bad?.outside], [undefined, undefined, undefined]);
  assert.deepEqual(
    independentAuditOf({ ...scan, audit: { ...audit, provenance: { result: "none" } } } as never)?.provenance,
    { result: "none" },
  );
});
