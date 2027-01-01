import { useCardActions, type AppCardProps } from "../hooks/useCardActions";
import type { App } from "../types";
import { cardDescriptionStyle, ellipsis, surfaceStyle } from "../utils";
import { ownerOf, titleOf } from "../author";
import { AppBadges, NoAuditNote } from "./AppBadges";
import { AppMonogram } from "./AppIdentity";
import { AppStats } from "./AppStats";
import { CardButtons, cardTitleStyle, fullRow, latestVersionText, StatusPills, storeRuleNote } from "./AppCardParts";
import type { CardActions } from "./AppCardParts";
import { colors } from "../styles";
import { ShownDescription } from "./MachineTranslation";
export function AppCard(props: AppCardProps) {
  const a = useCardActions(props);
  return <AppRow app={props.app} a={a} />;
}

// What the plugin is, or for an update what it brings, across both columns.
function RowDescription({ app, a }: { app: App; a: CardActions }) {
  const { t, latest, notes } = a;
  return !app.error && notes ? (
    <small
      className="deckyhub-card-notes deckyhub-row-description"
      style={{ ...cardDescriptionStyle, gridColumn: 2, gridRow: 3, minHeight: 0, color: "#d8e6f0" }}
    >
      <strong style={{ color: colors.warning }}>{t("details.whatsNew", { version: `v${latest}` })}:</strong> {notes}
    </small>
  ) : (
    <small
      className="deckyhub-row-description"
      style={{ ...cardDescriptionStyle, gridColumn: 2, gridRow: 3, minHeight: 0, color: colors.muted }}
    >
      {app.store
        ? t("release.inStore")
        : app.error || (
            <>
              {app.storeRule ? storeRuleNote(t, app) : t("appcard.byAuthor", { author: ownerOf(app) })} ·{" "}
              <ShownDescription app={app} t={t} />
            </>
          )}
    </small>
  );
}

// One line of a list. The name is a direct child here too, so a row's buttons are found from its heading.
// Name, its release / stats, the description on up to two lines, then the status and badges across the whole card.
function AppRow({ app, a }: { app: App; a: CardActions }) {
  const { t } = a;
  return (
    <div
      className="deckyhub-app-row deckyhub-focus-ring"
      style={{
        ...surfaceStyle,
        display: "grid",
        gridTemplateColumns: "40px minmax(0, 1fr) 170px",
        gridTemplateRows: "auto auto auto auto",
        alignItems: "center",
        columnGap: 12,
        rowGap: 2,
        padding: "8px 12px",
      }}
    >
      <AppMonogram app={app} style={{ gridRow: "1 / 4", width: 40, height: 40, fontSize: "0.85em" }} />
      <h3 style={{ ...cardTitleStyle, gridColumn: 2, gridRow: 1 }}>{titleOf(app, a.t)}</h3>
      {/* The release an Install / Update gives, then the stats. */}
      <div
        style={{
          gridColumn: 2,
          gridRow: 2,
          display: "flex",
          gap: 10,
          minWidth: 0,
          overflow: "hidden",
          whiteSpace: "nowrap",
          color: colors.subtle,
          fontSize: "max(12px, 0.8em)",
        }}
      >
        {/* A long version ("v2025.10.27-dddf365") gives way with "…"; the counts always show. */}
        <span style={{ ...ellipsis, color: colors.textSecondary }}>
          {t("settings.latestVersion", { version: latestVersionText(t, app) })}
        </span>
        <AppStats app={app} t={t} noUpdated />
      </div>
      {/* Status and badges. */}
      <div
        style={{
          ...fullRow,
          gridRow: 4,
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          // Each pill has its own right margin.
          gap: "4px 0",
        }}
      >
        <StatusPills app={app} a={a} />
        <AppBadges app={app} t={t} noteElsewhere />
      </div>
      <RowDescription app={app} a={a} />
      <div style={{ gridColumn: 2, gridRow: 5 }}>
        <NoAuditNote app={app} t={t} />
      </div>
      {/* At the top, so a badge or note arriving later can't move the button away from a press. */}
      <div style={{ gridColumn: 3, gridRow: "1 / 4", alignSelf: "start" }}>
        <CardButtons a={a} />
      </div>
    </div>
  );
}
