import { DialogButtonPrimary as Button, Focusable } from "@decky/ui";
import { useUiStyle } from "../uiStyle";
import type { ReactElement, ReactNode } from "react";
import { FaArrowCircleUp, FaArrowLeft, FaArrowUp, FaCompass, FaPlug, FaExternalLinkAlt, FaSync } from "react-icons/fa";
import { openExternalWeb } from "../external";
import { useT } from "../i18n";
import type { TFunc } from "../i18n/en";
import type { View } from "../types";
import { compactButtonStyle, infoNoticeStyle } from "../utils";
import {
  AiBadge,
  RustBadge,
  AUDIT_WARNINGS,
  ForkBadge,
  NoDescriptionBadge,
  NewProjectBadge,
  SelfUpdateBadge,
  DeprecatedBadge,
  PrereleaseOnlyBadge,
  RootBadge,
  StaleBadge,
  StoreBadge,
  InstalledRiskBadge,
  WarningBadge,
} from "./AppBadges";
import { NotScannedBadge, SCAN_BADGES, ScanBadge } from "./ScanBadges";
import { PageHeader } from "./Card";
import { KeepInView } from "./KeepInView";
import { LayoutToggle, type Layout } from "./LayoutToggle";
import { Notice } from "./Notice";

const buttonStyle = { ...compactButtonStyle, marginBottom: 0 };

// Where the audit warnings come from, opened from the badge notice.
const AUDIT_URL = "https://decky-extended-plugins.beallio.com/audit";

// Updates' and Discover's header: title, badge, description and actions (Back while
// browsing, Grid / List, Refresh, Update all), then the install disclaimer, cut to
// a line with More, and a notice explaining the badges.
export function ContentHeader({
  view,
  title,
  badge,
  description,
  onBack,
  layout,
  onLayout,
  onRefresh,
  updateAllCount,
  updatingAll,
  onUpdateAll,
}: {
  view: View;
  title: string;
  badge: ReactNode;
  description?: string;
  // Set while browsing Discover's list: goes back to its shelves.
  onBack?: () => void;
  // Set when the page offers the Grid / List switch.
  layout?: Layout;
  onLayout: (layout: Layout) => void;
  onRefresh: () => void;
  updateAllCount: number;
  updatingAll: boolean;
  onUpdateAll: () => void;
}) {
  const t = useT();
  return (
    <KeepInView>
      <PageHeader
        icon={view === "updates" ? <FaArrowCircleUp /> : view === "installed" ? <FaPlug /> : <FaCompass />}
        title={title}
        badge={badge}
        description={description}
        actions={
          <>
            {onBack && (
              <div className="deckyhub-back-button" style={{ flex: "0 0 150px" }}>
                <Button style={buttonStyle} onClick={onBack}>
                  <FaArrowLeft /> {t("nav.discover")}
                </Button>
              </div>
            )}
            {layout && (
              <div style={{ flex: "0 0 120px" }}>
                <LayoutToggle layout={layout} onChange={onLayout} />
              </div>
            )}
            <div style={{ flex: "0 0 180px" }}>
              <Button style={buttonStyle} onClick={onRefresh}>
                <FaSync /> {t("content.refresh")}
              </Button>
            </div>
            {updateAllCount > 1 && (
              <div style={{ flex: "0 0 220px" }}>
                <Button style={buttonStyle} disabled={updatingAll} onClick={onUpdateAll}>
                  <FaArrowUp /> {t("content.updateAll", { count: updateAllCount })}
                </Button>
              </div>
            )}
          </>
        }
      />
      <HeaderNotices />
    </KeepInView>
  );
}

// What each badge means, one block per badge: the badge notice opens with them.
export const badgeLegend = (t: TFunc): ReactElement[] => [
  <div
    key="deckyhub-root-legend"
    className="deckyhub-root-legend"
    style={{ display: "flex", alignItems: "center", gap: 4 }}
  >
    <RootBadge t={t} />
    <span>{t("appcard.runsAsRootHint")}</span>
  </div>,
  <div
    key="deckyhub-fork-legend"
    className="deckyhub-fork-legend"
    style={{ display: "flex", alignItems: "center", gap: 4 }}
  >
    <ForkBadge t={t} />
    <span>{t("appcard.forkHint")}</span>
  </div>,
  <div
    key="deckyhub-ai-legend"
    className="deckyhub-ai-legend"
    style={{ display: "flex", alignItems: "center", gap: 4 }}
  >
    <AiBadge t={t} />
    <span>{t("appcard.aiHint")}</span>
  </div>,
  <div
    key="deckyhub-self-update-legend"
    className="deckyhub-self-update-legend"
    style={{ display: "flex", alignItems: "center", gap: 4 }}
  >
    <SelfUpdateBadge t={t} method="own" />
    <span>{t("appcard.selfUpdate.legend")}</span>
  </div>,
  <div
    key="deckyhub-deprecated-legend"
    className="deckyhub-deprecated-legend"
    style={{ display: "flex", alignItems: "center", gap: 4 }}
  >
    <DeprecatedBadge t={t} source="archived" />
    <span>{t("appcard.deprecated.legend")}</span>
  </div>,
  <div
    key="deckyhub-new-project-legend"
    className="deckyhub-new-project-legend"
    style={{ display: "flex", alignItems: "center", gap: 4 }}
  >
    <NewProjectBadge t={t} />
    <span>{t("appcard.newProjectHint")}</span>
  </div>,
  <div
    key="deckyhub-rust-legend"
    className="deckyhub-rust-legend"
    style={{ display: "flex", alignItems: "center", gap: 4 }}
  >
    <RustBadge t={t} />
    <span>{t("appcard.rustHint")}</span>
  </div>,
  <div
    key="deckyhub-prerelease-only-legend"
    className="deckyhub-prerelease-only-legend"
    style={{ display: "flex", alignItems: "center", gap: 4 }}
  >
    <PrereleaseOnlyBadge t={t} />
    <span>{t("appcard.prereleaseOnlyHint")}</span>
  </div>,
  <div
    key="deckyhub-no-description-legend"
    className="deckyhub-no-description-legend"
    style={{ display: "flex", alignItems: "center", gap: 4 }}
  >
    <NoDescriptionBadge t={t} />
    <span>{t("appcard.noDescriptionHint")}</span>
  </div>,
  <div
    key="deckyhub-store-legend"
    className="deckyhub-store-legend"
    style={{ display: "flex", alignItems: "center", gap: 4 }}
  >
    <StoreBadge t={t} downloads={0} />
    <span>{t("appcard.inStoreLegend")}</span>
  </div>,
  <div
    key="deckyhub-installed-flagged-legend"
    className="deckyhub-installed-flagged-legend"
    style={{ display: "flex", alignItems: "center", gap: 4 }}
  >
    <InstalledRiskBadge t={t} risk={{ threat: true, warnings: [] }} />
    <span>{t("appcard.installedFlaggedLegend")}</span>
  </div>,
  <div
    key="deckyhub-stale-legend"
    className="deckyhub-stale-legend"
    style={{ display: "flex", alignItems: "center", gap: 4 }}
  >
    <StaleBadge t={t} />
    <span>{t("appcard.noReleaseInYearHint")}</span>
  </div>,
  <div key="deckyhub-scan-legend" className="deckyhub-scan-legend" style={{ display: "grid", gap: 6 }}>
    {SCAN_BADGES.map((kind) => (
      <div key={kind} style={{ display: "flex", alignItems: "center", gap: 4 }}>
        <ScanBadge t={t} kind={kind} />
        <span>{t(`appcard.scan.${kind}.hint`)}</span>
      </div>
    ))}
    <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
      <NotScannedBadge t={t} />
      <span>{t("scan.notScanned")}</span>
    </div>
  </div>,
  <div key="deckyhub-warning-legend" className="deckyhub-warning-legend" style={{ display: "grid", gap: 6 }}>
    <span>{t("appcard.warningsIntro")}</span>
    <div>
      <Button style={{ ...buttonStyle, width: "auto" }} onClick={() => openExternalWeb(AUDIT_URL)}>
        <FaExternalLinkAlt /> {t("appcard.auditLink")}
      </Button>
    </div>
    {AUDIT_WARNINGS.map((warning) => (
      <div key={warning} style={{ display: "flex", alignItems: "center", gap: 4 }}>
        <WarningBadge t={t} warning={warning} />
        <span>{t(`appcard.warning.${warning}.hint`)}</span>
      </div>
    ))}
  </div>,
];

// The install disclaimer and the badge notice under a page's title, in both UI styles.
export function HeaderNotices() {
  const t = useT();
  // Experimental: the two side by side, so the plugins start higher up.
  const experimental = useUiStyle() === "experimental";
  const notices = (
    <>
      {/* One line each, so plugins show above the fold. The badges get their own notice:
          their tooltips never show on a Deck (no hover), and they aren't part of the warning. */}
      <Notice className="deckyhub-disclaimer" text={t("install.disclaimer")} />
      <Notice
        className="deckyhub-badge-notice"
        style={infoNoticeStyle}
        openStyle={{ gridColumn: "1 / -1" }}
        text={t("appcard.badgesNotice")}
        more={<>{badgeLegend(t)}</>}
      />
    </>
  );
  return experimental ? (
    <Focusable flow-children="right" className="dh-exp-notices">
      {notices}
    </Focusable>
  ) : (
    notices
  );
}
