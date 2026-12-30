import { DialogButtonPrimary as Button, Focusable } from "@decky/ui";
import type { CSSProperties } from "react";
import { FaCog, FaPowerOff } from "react-icons/fa";
import type { TFunc } from "../i18n/en";
import type { useCardActions } from "../hooks/useCardActions";
import { colors, tint } from "../styles";
import type { App } from "../types";
import { compactButtonStyle, ellipsis, statusKey, visuallyHidden } from "../utils";
import { displayVersion } from "../version";
import { pillStyle } from "./badgeStyles";

export type CardActions = ReturnType<typeof useCardActions>;

export const fullRow = { gridColumn: "1 / -1" };
export const cardTitleStyle = {
  margin: 0,
  overflow: "hidden",
  color: colors.text,
  fontSize: "1.05em",
  fontWeight: 700,
  lineHeight: 1.2,
  textOverflow: "ellipsis",
  whiteSpace: "nowrap" as const,
};

// The newest release's version; no release and no error yet means its GitHub check is still running.
export function latestVersionText(t: TFunc, app: App) {
  if (app.storeRule?.blocked) return displayVersion(app.storeRule.latest) || "—";
  if (app.store || (!app.latestVersion && app.error)) return "—";
  return app.latestVersion ? displayVersion(app.latestVersion) : t("settings.checkingUpdate");
}

// What the card of a plugin the Decky store lists says about who installs it. "" for any other plugin.
export function storeRuleNote(t: TFunc, app: App) {
  const rule = app.storeRule;
  if (!rule) return "";
  if (rule.newer && !app.updateAvailable) return t("storeRule.newer", { version: displayVersion(rule.latest) });
  return t(rule.blocked ? "storeRule.managed" : "storeRule.github");
}

// The status pill, and the channel pill when a pre-release override is set (stable is the default).
export function StatusPills({ app, a }: { app: App; a: CardActions }) {
  const { t, deckyInstalling, accent } = a;
  return (
    <>
      <span style={{ ...pillStyle, ...tint(accent) }}>
        {deckyInstalling ? t("status.installing") : t(statusKey(app))}
      </span>
      {app.channel === "prerelease" && (
        <span style={{ ...pillStyle, ...tint(colors.prerelease) }}>
          {t("appcard.channel", { channel: t("appcard.channelPrerelease") })}
        </span>
      )}
    </>
  );
}

// Enable / Disable on the Installed page: only its icon when Update needs the room.
export function SwitchButton({ a, style }: { a: CardActions; style?: CSSProperties }) {
  if (!a.pluginSwitch) return null;
  const { label, ...button } = a.pluginSwitch;
  return (
    <div style={a.quickAction ? { flex: "0 0 44px" } : { flex: 1, minWidth: 0 }}>
      <Button style={{ ...style, ...(a.quickAction && { padding: 0 }) }} {...button}>
        <FaPowerOff /> <span style={a.quickAction ? visuallyHidden : ellipsis}>{a.t(label)}</span>
      </Button>
    </div>
  );
}

// Install/Update, with Manage as a gear beside it; Manage alone takes the full width.
export function CardButtons({ a, row }: { a: CardActions; row: boolean }) {
  const { t, quickAction: quick, isUpdate, QuickIcon, busyLabel, quickLabel, quickButtonProps, openManage } = a;
  return (
    <Focusable flow-children="right" style={{ display: "flex", gap: 8, ...(row ? {} : { ...fullRow, gridRow: 9 }) }}>
      {quick && (
        <div style={{ flex: 1, minWidth: 0 }}>
          <Button
            style={{ ...compactButtonStyle, marginBottom: 0 }}
            {...(row && { "aria-label": busyLabel ?? quickLabel })}
            {...quickButtonProps}
          >
            {/* A row's Latest line names the version, so its button can say just Update / Install
                ("Update to v0.9.…" got cut short); its accessible name stays complete. */}
            <QuickIcon />{" "}
            <span style={ellipsis}>
              {busyLabel ?? (row ? t(isUpdate ? "appcard.update" : "appcard.install") : quickLabel)}
            </span>
          </Button>
        </div>
      )}
      <SwitchButton a={a} style={{ ...compactButtonStyle, marginBottom: 0 }} />
      <div style={quick ? { flex: "0 0 44px" } : { flex: 1 }}>
        <Button style={{ ...compactButtonStyle, marginBottom: 0, ...(quick && { padding: 0 }) }} onClick={openManage}>
          {/* The label stays as hidden text, so the gear keeps its name for screen readers and tests. */}
          <FaCog /> <span style={quick ? visuallyHidden : undefined}>{t("appcard.manage")}</span>
        </Button>
      </div>
    </Focusable>
  );
}
