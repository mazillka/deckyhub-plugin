import { DialogButtonPrimary as Button, Focusable } from "@decky/ui";
import { FaEllipsisH } from "react-icons/fa";
import { cardDescriptionStyle, ellipsis, statusKey, visuallyHidden } from "../../utils";
import { displayVersion } from "../../version";
import { AppBadges } from "../AppBadges";
import { AppMonogram } from "../AppIdentity";
import { AppStats } from "../AppStats";
import { latestVersionText, storeRuleNote, type CardActions } from "../AppCardParts";
import { ownerOf, titleOf } from "../../author";
import { useCardActions, type AppCardProps } from "../../hooks/useCardActions";
import type { App } from "../../types";
import type { ReactNode } from "react";
import { ShownDescription } from "../MachineTranslation";

function Status({ app, a }: { app: App; a: CardActions }) {
  return (
    <span className="dh-exp-status" style={{ color: a.accent, borderColor: `${a.accent}88` }}>
      {a.deckyInstalling ? a.t("status.installing") : a.t(statusKey(app))}
    </span>
  );
}

// The version chip: installed → latest.
function Version({ app, a }: { app: App; a: CardActions }) {
  return (
    <span className="dh-exp-version">
      {app.installedVersion && (
        <>
          {displayVersion(app.installedVersion)} {a.isUpdate && "→"}{" "}
        </>
      )}
      {(!app.installedVersion || a.isUpdate) && <b>{latestVersionText(a.t, app)}</b>}
    </span>
  );
}

function Buttons({ a }: { a: CardActions }) {
  const { t, quickAction: quick, QuickIcon, busyLabel, quickLabel, quickButtonProps, menuShortcuts, openMenu } = a;
  return (
    <Focusable flow-children="right" className="dh-exp-buttons">
      {quick && (
        <div className="dh-exp-primary" style={{ flex: 1, minWidth: 0 }}>
          <Button aria-label={busyLabel ?? quickLabel} {...quickButtonProps}>
            <QuickIcon /> <span style={ellipsis}>{busyLabel ?? t("appcard.update")}</span>
          </Button>
        </div>
      )}
      <div style={{ flex: "0 0 48px", marginLeft: "auto" }}>
        <Button style={{ padding: 0 }} onClick={openMenu} {...menuShortcuts}>
          <FaEllipsisH /> <span style={visuallyHidden}>{t("appcard.manage")}</span>
        </Button>
      </div>
    </Focusable>
  );
}

// What an update brings, or what the plugin is.
function textOf(app: App, a: CardActions): ReactNode {
  const { t, latest, notes } = a;
  if (!app.error && notes) return `${t("details.whatsNew", { version: `v${latest}` })}: ${notes}`;
  if (app.store) return t("release.inStore");
  return (
    app.error || (
      <>
        {app.storeRule ? storeRuleNote(t, app) : t("appcard.byAuthor", { author: ownerOf(app) })} ·{" "}
        <ShownDescription app={app} t={t} />
      </>
    )
  );
}

function Row({ app, a }: { app: App; a: CardActions }) {
  return (
    <div className="dh-exp-row deckyhub-focus-ring">
      <AppMonogram app={app} style={{ width: 48, height: 48, borderRadius: 14 }} />
      <h3 style={{ gridColumn: 2, gridRow: 1 }}>{titleOf(app, a.t)}</h3>
      <small
        style={{
          ...cardDescriptionStyle,
          gridColumn: 2,
          gridRow: 2,
          minHeight: 0,
          color: app.error ? "#ff6b6b" : "var(--exp-muted)",
        }}
      >
        {textOf(app, a)}
      </small>
      <div style={{ gridColumn: 3, gridRow: "1 / 3", display: "grid", justifyItems: "end", gap: 6 }}>
        <Status app={app} a={a} />
        <Version app={app} a={a} />
      </div>
      <div style={{ gridColumn: 4, gridRow: "1 / 3" }}>
        <Buttons a={a} />
      </div>
      <div style={{ gridColumn: "2 / -1", gridRow: 3 }}>
        <small style={{ display: "inline-flex", gap: 10, marginRight: 10, color: "var(--exp-muted)" }}>
          <AppStats app={app} t={a.t} />
        </small>
        <AppBadges app={app} t={a.t} />
      </div>
    </div>
  );
}

// Experimental: a plugin as a tile with a colored cover (its category's hue), a version
// chip (installed → latest) and one gradient button. Same actions as the Default card
// (useCardActions): Install / Update with Y / X / Menu on it, and Manage.
export function ExpAppCard(props: AppCardProps) {
  const a = useCardActions(props);
  return <Row app={props.app} a={a} />;
}
