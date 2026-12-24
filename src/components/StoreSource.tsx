import type { ReactNode } from "react";
import { DialogButton, Focusable, showModal } from "@decky/ui";
import type { TFunc } from "../i18n/en";
import type { App, RepoPreference } from "../types";
import { colors, modalButtonStyle, surfaceStyle } from "../styles";
import { chooseGithub, chooseStore, displayVersion } from "../version";
import { saveRepoSettings } from "../api";
import { showError } from "../notify";
import { AppBadges } from "./AppBadges";
import { keepInView } from "./KeepInView";
import { WideConfirmModal } from "./WideModal";

const versionsOf = (app: App) => ({
  name: app.name,
  repo: app.repo,
  installed: displayVersion(app.installedVersion ?? ""),
  store: displayVersion(app.storeRule?.latest ?? ""),
  github: displayVersion(app.githubOffer?.version ?? ""),
});

// Everything to weigh before a Decky store plugin's updates come from GitHub: where they come from now and after,
// what DeckyHub can't tell, and the release's own badges. Cancel changes nothing, and accepting installs nothing.
export function askGithubSource(t: TFunc, app: App, onAccept: () => void, closeModal?: () => void) {
  const values = versionsOf(app);
  const block = (key: string, content: ReactNode) => (
    <Focusable key={key} onActivate={() => {}} onFocus={keepInView}>
      {content}
    </Focusable>
  );
  showModal(
    <WideConfirmModal
      strTitle={t("store.switch.title", values)}
      strDescription={
        <Focusable flow-children="down" style={{ overflowWrap: "anywhere" }}>
          {block("now", <p>{t("store.switch.now", values)}</p>)}
          {block("after", <p>{t("store.switch.after", values)}</p>)}
          {block("facts", <p style={{ color: colors.caution }}>{t("store.switch.facts", values)}</p>)}
          {block(
            "badges",
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
              <AppBadges app={app} t={t} />
            </div>,
          )}
          {block("nothing", <p>{t("store.switch.nothing")}</p>)}
        </Focusable>
      }
      strOKButtonText={t("store.switch.ok")}
      onOK={() => {
        onAccept();
        closeModal?.();
      }}
    />,
  );
}

// Updates: Decky store plugins with a newer release on GitHub, apart from the updates DeckyHub offers and in none of
// their counts, until the user chooses for each one.
export function StoreOffers({
  t,
  apps,
  preferences,
  onPreferenceChange,
}: {
  t: TFunc;
  apps: App[];
  preferences: Record<string, RepoPreference>;
  onPreferenceChange: (repo: string, preference: RepoPreference) => void;
}) {
  const offered = apps.filter((app) => app.githubOffer && !app.githubOffer.dismissed);
  if (!offered.length) return null;
  const save = (app: App, next: RepoPreference) => {
    onPreferenceChange(app.repo, next);
    saveRepoSettings(app.repo, next).catch(showError);
  };
  return (
    <Focusable
      flow-children="down"
      className="deckyhub-store-offers"
      style={{ display: "grid", gap: 8, marginTop: 12 }}
    >
      <strong>{t("store.offer.title")}</strong>
      <small>{t("store.offer.explain")}</small>
      {offered.map((app) => {
        const preference = preferences[app.repo] ?? { channel: "stable" as const };
        return (
          <div key={app.id} style={{ ...surfaceStyle, display: "grid", gap: 6, padding: "10px 12px" }}>
            <strong>{app.name}</strong>
            <small style={{ overflowWrap: "anywhere" }}>{t("store.offer.line", versionsOf(app))}</small>
            <Focusable flow-children="right" style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
              <DialogButton
                style={{ ...modalButtonStyle, width: "auto", flex: "1 1 auto" }}
                onClick={() => askGithubSource(t, app, () => save(app, chooseGithub(preference)))}
              >
                {t("store.offer.choose")}
              </DialogButton>
              <DialogButton
                style={{ ...modalButtonStyle, width: "auto", flex: "1 1 auto" }}
                onClick={() => save(app, chooseStore(preference))}
              >
                {t("store.offer.keep")}
              </DialogButton>
            </Focusable>
          </div>
        );
      })}
    </Focusable>
  );
}
