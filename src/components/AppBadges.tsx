import { Focusable } from "@decky/ui";
import type { TFunc } from "../i18n/en";
import { FaShieldAlt } from "react-icons/fa";
import { collectFindings, deprecatedHint, selfUpdateHint } from "../findings";
import { keepInView } from "./KeepInView";
import { AUDIT_WARNINGS, installWarnings, isAuditWarning, type App, type AuditWarning } from "../types";
import { installedRiskReasons } from "../notify";
import { independentAuditOf } from "../independentAudit";
import { colors, tint } from "../styles";
import { pillStyle } from "./badgeStyles";
import { NotScannedBadge, ScanBadge, scanSummary, ScanUnavailableBadge, SCAN_COLORS } from "./ScanBadges";
import { isStale, releasedAt } from "./AppStats";
import { isNewProject } from "../sorting";

// The Runs as root badge, also shown in Discover's legend that explains it.
export const RootBadge = ({ t }: { t: TFunc }) => (
  <span title={t("appcard.runsAsRootHint")} style={{ ...pillStyle, ...tint(colors.caution) }}>
    {t("appcard.runsAsRoot")}
  </span>
);

export { AUDIT_WARNINGS };

export const WarningBadge = ({ t, warning, prerelease }: { t: TFunc; warning: AuditWarning; prerelease?: boolean }) => {
  const color = warning === "blocked" || warning === "not-in-source" ? colors.dangerSoft : colors.caution;
  const label = t(`appcard.warning.${warning}`);
  // nowrap: beside the legend's text a long label squeezed onto three lines (seen on a Deck).
  return (
    <span
      title={t(`appcard.warning.${warning}.hint`)}
      style={{
        ...pillStyle,
        whiteSpace: warning === "not-in-source" ? "normal" : "nowrap",
        overflowWrap: warning === "not-in-source" ? "anywhere" : undefined,
        ...tint(color),
      }}
    >
      {prerelease ? `${t("appcard.channelPrerelease")}: ${label}` : label}
    </span>
  );
};

// Red warnings lead, so the colours sit in blocks and the worst is read first.
const isRed = (key: string) => key === "blocked" || key === "not-in-source";
const redFirst = (a: string, b: string) => Number(isRed(b)) - Number(isRed(a));

// Show warnings for the card asset when hydration identifies it; otherwise preserve both known sets.
function AuditWarnings({ app, t }: { app: App; t: TFunc }) {
  if (app.latestPrerelease === true) {
    return (
      <>
        {installWarnings(app)
          .filter(isAuditWarning)
          .sort(redFirst)
          .map((key) => (
            <WarningBadge key={key} t={t} warning={key} prerelease />
          ))}
      </>
    );
  }
  if (app.latestPrerelease === false) {
    return (
      <>
        {installWarnings(app)
          .filter(isAuditWarning)
          .sort(redFirst)
          .map((key) => (
            <WarningBadge key={key} t={t} warning={key} />
          ))}
      </>
    );
  }
  const stable = app.stats?.warnings ?? [];
  const prerelease =
    app.channel === "prerelease" ? (app.stats?.prereleaseWarnings ?? []).filter((key) => !stable.includes(key)) : [];
  return (
    <>
      {stable
        .filter(isAuditWarning)
        .sort(redFirst)
        .map((key) => (
          <WarningBadge key={key} t={t} warning={key} />
        ))}
      {prerelease
        .filter(isAuditWarning)
        .sort(redFirst)
        .map((key) => (
          <WarningBadge key={key} t={t} warning={key} prerelease />
        ))}
    </>
  );
}

// New project: the GitHub repository is under 30 days old. A fact about its age, nothing about quality or safety.
// Also shown in Discover's legend.
export const NewProjectBadge = ({ t, created }: { t: TFunc; created?: string }) => (
  <span
    title={created ? new Date(created).toLocaleDateString() : t("appcard.newProjectHint")}
    style={{ ...pillStyle, whiteSpace: "nowrap", ...tint(colors.info) }}
  >
    {t("appcard.newProject")}
  </span>
);

// Self-updater: the plugin's code updates itself, so the scans and warnings only speak for the release they looked at.
// A fact in the Runs as root colour. The hint says which way, and the legend and the findings spell it out, since a
// tooltip never shows on a Deck. Nothing for a method this release doesn't know.
export const SelfUpdateBadge = ({ t, method, root }: { t: TFunc; method?: string; root?: boolean | null }) => {
  const hint = selfUpdateHint(method, root === true);
  return hint ? (
    <span title={t(hint)} style={{ ...pillStyle, whiteSpace: "nowrap", ...tint(colors.caution) }}>
      {t("appcard.selfUpdate")}
    </span>
  ) : null;
};

// Deprecated: why is in the hint, the legend and Manage (DeprecatedNote). Nothing for a reason this release doesn't know.
export const DeprecatedBadge = ({ t, source }: { t: TFunc; source?: string }) => {
  const hint = deprecatedHint(source);
  return hint ? (
    <span title={t(hint)} style={{ ...pillStyle, whiteSpace: "nowrap", ...tint(colors.caution) }}>
      {t("appcard.deprecated")}
    </span>
  ) : null;
};

// Manage's lines about it, for store-only plugins too: which of the reasons, where to read it, and the replacement.
export function DeprecatedNote({ app, t }: { app: App; t: TFunc }) {
  const { deprecated, deprecatedUrl, replacedBy } = app.stats ?? {};
  const hint = deprecatedHint(deprecated);
  return hint ? (
    <small className="deckyhub-deprecated-note" style={{ flexBasis: "100%", overflowWrap: "anywhere" }}>
      <strong>{t("appcard.deprecated")}</strong> — {t(hint)}
      {deprecatedUrl ? ` ${t("appcard.deprecated.where", { url: deprecatedUrl })}` : ""}
      {replacedBy ? ` · ${t("appcard.deprecated.replacedBy", { repo: replacedBy })}` : ""}
    </small>
  ) : null;
}

// The Fork badge: a fork the registry lists because it carries a plugin on after its
// original stopped. Also shown in Discover's legend that explains it.
export const ForkBadge = ({ t, repo }: { t: TFunc; repo?: string }) => (
  <span
    title={repo ? t("appcard.forkOf", { repo }) : t("appcard.forkHint")}
    style={{ ...pillStyle, ...tint(colors.muted) }}
  >
    {t("appcard.fork")}
  </span>
);

// The Decky store lists a plugin with this name (the registry matches by name; the store names no repository).
export const StoreBadge = ({ t, downloads }: { t: TFunc; downloads: number }) => (
  <span
    title={t("appcard.inStoreHint", { count: downloads.toLocaleString() })}
    style={{ ...pillStyle, ...tint(colors.blue) }}
  >
    {t("appcard.inStore")}
  </span>
);

// The AI badge: the plugin's repository has files that set it up for AI coding assistants
// (the registry's stats.json lists them), so it's likely developed with AI help. Also shown
// in Discover's legend, which says what it does and doesn't mean.
const AI_COLOR = "#c49bff";
export const AiBadge = ({ t, files }: { t: TFunc; files?: string[] }) => (
  <span
    className="deckyhub-ai-badge"
    title={files?.length ? t("appcard.aiFiles", { files: files.join(", ") }) : t("appcard.aiHint")}
    style={{ ...pillStyle, ...tint(AI_COLOR) }}
  >
    {t("appcard.ai")}
  </span>
);

// The Rust badge: the plugin's repository has Rust code (the registry's stats.json says so).
// It says what the plugin is written in, nothing about its quality or safety.
const RUST_COLOR = "#ffb08a";
export const RustBadge = ({ t }: { t: TFunc }) => (
  <span title={t("appcard.rustHint")} style={{ ...pillStyle, ...tint(RUST_COLOR) }}>
    {t("appcard.rust")}
  </span>
);

// Pre-release only: no stable release, so the card offers pre-releases (hydrate). No description:
// its author hasn't said what it does. Both also shown in Discover's legend.
export const PrereleaseOnlyBadge = ({ t }: { t: TFunc }) => (
  <span title={t("appcard.prereleaseOnlyHint")} style={{ ...pillStyle, whiteSpace: "nowrap", ...tint(colors.caution) }}>
    {t("appcard.prereleaseOnly")}
  </span>
);
export const NoDescriptionBadge = ({ t }: { t: TFunc }) => (
  <span title={t("appcard.noDescriptionHint")} style={{ ...pillStyle, whiteSpace: "nowrap", ...tint(colors.caution) }}>
    {t("appcard.noDescription")}
  </span>
);

// No release in a year. Also shown in Discover's legend.
export const StaleBadge = ({ t, released }: { t: TFunc; released?: number }) => (
  <span
    title={released ? new Date(released).toLocaleDateString() : t("appcard.noReleaseInYearHint")}
    style={{ ...pillStyle, ...tint(colors.dangerSoft) }}
  >
    {t("appcard.noReleaseInYear")}
  </span>
);

// What an update changes in the audit's warnings, against the installed version's.
export function UpdateWarningChanges({ app, t }: { app: App; t: TFunc }) {
  if (!app.updateAvailable || !app.installedAssets?.[0]) return null;
  const before = app.installedRisk?.warnings ?? [];
  const after = auditKeys(app);
  const label = (keys: string[]) => keys.map((key) => t(`appcard.warning.${key}` as Parameters<TFunc>[0])).join(", ");
  const added = after.filter((key) => !before.includes(key));
  const dropped = before.filter((key) => isAuditWarning(key) && !after.includes(key));
  return (
    <>
      {added.length > 0 && (
        <small style={{ color: colors.caution }}>{t("updates.newWarnings", { warnings: label(added) })}</small>
      )}
      {dropped.length > 0 && (
        <small style={{ color: colors.muted }}>{t("updates.droppedWarnings", { warnings: label(dropped) })}</small>
      )}
    </>
  );
}

// The other badges describe the release the card would install; this one, first, the installed version when that's another one.
// Shown only when that's another release than the card's: its badges already describe the card's own.
export const installedRiskShown = (app: App) =>
  Boolean(app.installedRisk) && app.installedAssets?.[0]?.url !== app.assets[0]?.url;

export const InstalledRiskBadge = ({ t, risk }: { t: TFunc; risk: NonNullable<App["installedRisk"]> }) => {
  const reasons = installedRiskReasons(t, risk);
  return reasons ? (
    <span
      title={t("appcard.installedFlagged.hint", { reasons })}
      style={{ ...pillStyle, whiteSpace: "nowrap", ...tint(colors.dangerSoft) }}
    >
      <FaShieldAlt /> {t("appcard.installedFlagged")}
    </span>
  ) : null;
};

// The audit warnings the card shows, for the release it would install (see AuditWarnings).
const auditKeys = (app: App) =>
  [
    ...new Set(
      app.latestPrerelease === undefined
        ? [
            ...(app.stats?.warnings ?? []),
            ...(app.channel === "prerelease" ? (app.stats?.prereleaseWarnings ?? []) : []),
          ]
        : installWarnings(app),
    ),
  ].filter(isAuditWarning);

export const findingsOf = (app: App) =>
  collectFindings({
    warnings: auditKeys(app),
    sourceMismatch: Boolean(app.scan && (independentAuditOf(app.scan)?.source?.findings.length ?? 0) > 0),
    scan:
      app.scan === undefined
        ? undefined
        : app.scan && !app.scan.unverifiedMatch
          ? scanSummary(app.scan, app.virusTotal, app.metaDefender).kind
          : null,
    root: app.stats?.root === true,
    selfUpdate: app.stats?.selfUpdate,
    deprecated: app.stats?.deprecated,
    prereleaseOnly: app.prereleaseOnly === true,
    stale: isStale(releasedAt(app)),
  });

// No stats.json entry (a repository of the user's own, or the file couldn't be read): no warnings would read as none found.
export const NoAuditNote = ({ app, t }: { app: App; t: TFunc }) =>
  app.stats ? null : <small style={{ color: colors.caution, width: "100%" }}>{t("restore.noAudit")}</small>;

// Everything the audit, the scans and the registry say about the release, each fact with its
// explanation (src/findings.ts). No verdict and no score: the user decides. One focus target, so
// the D-pad scrolls to it like the scan report below it.
export function FindingsSummary({ app, t }: { app: App; t: TFunc }) {
  const { findings, scanned } = findingsOf(app);
  return (
    <Focusable
      onActivate={() => {}}
      onFocus={keepInView}
      className="deckyhub-findings"
      style={{ display: "grid", gap: 8, padding: "12px 14px", borderRadius: 10, border: `1px solid ${colors.muted}55` }}
    >
      <strong>{t("risk.title")}</strong>
      <small>{t("risk.intro")}</small>
      {findings.length > 0 ? (
        <ul style={{ margin: 0, paddingLeft: 18, display: "grid", gap: 6 }}>
          {findings.map((finding) => (
            <li key={finding.label} style={{ fontSize: "max(12px, 0.85em)" }}>
              <strong style={{ color: finding.tone === "danger" ? colors.dangerSoft : colors.caution }}>
                {t(finding.label as Parameters<TFunc>[0])}
              </strong>
              {finding.hint && <> — {t(finding.hint as Parameters<TFunc>[0])}</>}
            </li>
          ))}
        </ul>
      ) : (
        scanned === true && app.stats && <small>{t("risk.none")}</small>
      )}
      {app.stats?.selfUpdate && app.stats.selfUpdateSigns?.length ? (
        <small style={{ overflowWrap: "anywhere" }}>
          {t("appcard.selfUpdate.where", { where: app.stats.selfUpdateSigns.join(", ") })}
        </small>
      ) : null}
      <NoAuditNote app={app} t={t} />
      {app.scanUnavailable && <small style={{ color: colors.caution }}>{t("scan.unavailable")}</small>}
      {scanned === false && (
        <small style={{ color: colors.caution }}>
          {t(app.scan?.unverifiedMatch ? "scan.unverifiedMatch" : "scan.notScanned")}
        </small>
      )}
    </Focusable>
  );
}

// Installed version flagged / Runs as root / Fork / AI / Pre-release only / No description / audit warnings / virus scan / No release in a year, shared by the card and its Manage window.
export function AppBadges({ app, t, noteElsewhere }: { app: App; t: TFunc; noteElsewhere?: boolean }) {
  const released = releasedAt(app);
  // Installed from the Decky store, not GitHub: the other badges describe a GitHub release it doesn't offer.
  if (app.store)
    return (
      <>
        <DeprecatedBadge t={t} source={app.stats?.deprecated} />
        {app.stats?.store && <StoreBadge t={t} downloads={app.stats.store.downloads} />}
      </>
    );
  return (
    <>
      {/* Installed the card's own release: its badges already describe it. */}
      {installedRiskShown(app) && <InstalledRiskBadge t={t} risk={app.installedRisk!} />}
      <AuditWarnings app={app} t={t} />
      {app.stats?.root && <RootBadge t={t} />}
      <SelfUpdateBadge t={t} method={app.stats?.selfUpdate} root={app.stats?.root} />
      <DeprecatedBadge t={t} source={app.stats?.deprecated} />
      {isNewProject(app.stats?.created) && <NewProjectBadge t={t} created={app.stats?.created} />}
      {app.stats?.fork && <ForkBadge t={t} repo={app.stats.fork} />}
      {app.stats?.store && <StoreBadge t={t} downloads={app.stats.store.downloads} />}
      {app.stats?.ai?.length ? <AiBadge t={t} files={app.stats.ai} /> : null}
      {app.stats?.rust && <RustBadge t={t} />}
      {app.prereleaseOnly && <PrereleaseOnlyBadge t={t} />}
      {!app.description?.trim() && <NoDescriptionBadge t={t} />}
      {app.scan &&
        (independentAuditOf(app.scan)?.source?.findings.length ?? 0) > 0 &&
        !installWarnings(app).includes("not-in-source") && <WarningBadge t={t} warning="not-in-source" />}
      {app.scan &&
        (app.scan.unverifiedMatch ? (
          <small style={{ color: SCAN_COLORS.partial }}>{t("scan.unverifiedMatch")}</small>
        ) : (
          <ScanBadge t={t} {...scanSummary(app.scan, app.virusTotal, app.metaDefender)} />
        ))}
      {app.scan === null && <NotScannedBadge t={t} />}
      {app.scanUnavailable && <ScanUnavailableBadge t={t} />}
      <UpdateWarningChanges app={app} t={t} />
      {isStale(released) && <StaleBadge t={t} released={released} />}
      {!noteElsewhere && <NoAuditNote app={app} t={t} />}
    </>
  );
}
