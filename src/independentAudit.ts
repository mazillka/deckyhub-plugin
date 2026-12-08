import type { IndependentAudit, VirusScan } from "./types";

const status = (value: unknown) => ["complete", "incomplete", "error"].includes(value as string);
const str = (value: unknown) => typeof value === "string" && value.length > 0 && value.length <= 1024;

type Audit = NonNullable<VirusScan["audit"]>;

// Whether the audit's source comparison is well formed; a malformed one is dropped, not shown.
const sourceValid = (source: Audit["source"]): boolean =>
  Boolean(
    source &&
    status(source.result) &&
    Array.isArray(source.findings) &&
    source.findings.length <= 1000 &&
    source.findings.every((f) => f && ["source_path_missing", "source_file_differs"].includes(f.rule) && str(f.path)) &&
    (source.tag === undefined || str(source.tag)) &&
    (source.reason === undefined || str(source.reason)),
  );

// Whether the audit's dependency list is well formed; a malformed one is dropped, not shown.
const dependenciesValid = (deps: Audit["dependencies"]): deps is NonNullable<Audit["dependencies"]> =>
  Boolean(
    deps &&
    status(deps.result) &&
    Array.isArray(deps.packages) &&
    deps.packages.length <= 1000 &&
    deps.packages.every((p) => p && str(p.ecosystem) && str(p.name) && str(p.version) && str(p.source)) &&
    Array.isArray(deps.findings) &&
    deps.findings.length <= 1000 &&
    deps.findings.every((f) => f && str(f.ecosystem) && str(f.name) && str(f.version) && str(f.id)) &&
    Array.isArray(deps.issues) &&
    deps.issues.length <= 1000 &&
    deps.issues.every(str),
  );

const lineOk = (value: unknown) => Number.isSafeInteger(value) && (value as number) > 0;

// Whether the attestation check is well formed; a malformed one is dropped (shown as not checked), not shown.
const provenanceValid = (provenance: Audit["provenance"]): boolean =>
  Boolean(
    provenance &&
    ["verified", "none", "error"].includes(provenance.result) &&
    (["workflow", "ref", "commit", "run", "reason"] as const).every(
      (key) => provenance[key] === undefined || str(provenance[key]),
    ) &&
    (provenance.run === undefined || provenance.run.startsWith("https://")),
  );

// Whether a hosts or outside-paths list is well formed; a malformed one is dropped, not shown.
const reachValid = (items: unknown, key: "host" | "target"): boolean =>
  Array.isArray(items) &&
  items.length <= 1000 &&
  items.every((item) => item && str(item[key]) && str(item.path) && lineOk(item.line));

// Registry data is untrusted at runtime; never present a partial or mismatched report as complete.
export function independentAuditOf(scan: VirusScan | null): IndependentAudit | null {
  if (!scan || scan.unverifiedMatch || !scan.audit || typeof scan.audit !== "object") return null;
  const audit = scan.audit;
  if (
    !(["complete", "incomplete", "error"] as unknown[]).includes(audit.result) ||
    !(audit.root === null || typeof audit.root === "boolean") ||
    typeof audit.scannedAt !== "string" ||
    !Number.isFinite(Date.parse(audit.scannedAt)) ||
    !Array.isArray(audit.findings) ||
    audit.findings.length > 1000 ||
    !audit.findings.every(
      (f) =>
        f &&
        typeof f.rule === "string" &&
        typeof f.path === "string" &&
        f.path.length > 0 &&
        f.path.length <= 1024 &&
        Number.isSafeInteger(f.line) &&
        f.line > 0,
    )
  )
    return null;
  const validSource = sourceValid(audit.source);
  const deps = audit.dependencies;
  const validDeps = dependenciesValid(deps);
  const known = [
    "no-tls-check",
    "runs-downloads",
    "sensitive_file_read",
    "persistence_crontab",
    "persistence_systemd_enable",
    "privilege_setuid",
    "privilege_sudoers",
  ];
  const findings = audit.findings.filter((finding) => known.includes(finding.rule));
  const result: IndependentAudit = {
    ...audit,
    findings,
    result: findings.length !== audit.findings.length && audit.result === "complete" ? "incomplete" : audit.result,
  };
  if (!validSource) delete result.source;
  if (!provenanceValid(audit.provenance)) delete result.provenance;
  if (!reachValid(audit.hosts, "host")) delete result.hosts;
  if (!reachValid(audit.outside, "target")) delete result.outside;
  if (!validDeps) delete result.dependencies;
  else if (
    deps.binaries !== undefined &&
    (!Array.isArray(deps.binaries) ||
      deps.binaries.length > 1000 ||
      !deps.binaries.every((b) => b && str(b.path) && str(b.format) && Number.isSafeInteger(b.size) && b.size >= 0))
  ) {
    result.dependencies = { ...deps };
    delete result.dependencies.binaries;
  }
  return result;
}
