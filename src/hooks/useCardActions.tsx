import { Menu, MenuItem, Navigation, showContextMenu, showModal } from "@decky/ui";
import { useState, useSyncExternalStore } from "react";
import { FaArrowUp, FaSync } from "react-icons/fa";
import { confirmUninstall, uninstallNameOf } from "../components/AppDetailsFooter";
import { AppDetailsModal } from "../components/AppDetailsModal";
import { startPluginInstall } from "../components/InstallFlow";
import { plainNotes, showReleaseInfo } from "../components/ReleaseInfo";
import { openExternalWeb, rememberOpener } from "../external";
import { saveRepoSettings } from "../api";
import { versionChoices } from "./useRepoPreference";
import { useT } from "../i18n";
import type { TFunc } from "../i18n/en";
import { colors } from "../styles";
import { installWarnings, type App, type Asset, type HideableButton, type RepoPreference } from "../types";
import {
  installAction,
  isInstalling,
  listAppReleases,
  PLUGIN_INSTALL_TYPE,
  setDeckyPluginEnabled,
  showError,
  statusColor,
  subscribeInstalling,
} from "../utils";
import { displayVersion, plainVersion } from "../version";

// "row": one line of a list.
export type CardLayout = "card" | "row";

export type AppCardProps = {
  app: App;
  preference: RepoPreference;
  downloadDisabled?: boolean;
  hiddenButtons: HideableButton[];
  onDownload: (asset: Asset) => Promise<void>;
  onPreferenceChange: (repo: string, preference: RepoPreference) => void;
  onUninstalled: () => void;
  // Offers Enable / Disable in the card's menu, and is called once Decky has switched the plugin.
  onSwitched?: () => void;
  layout?: CardLayout;
  // Discover only: narrows the list to this plugin's author (count: how many plugins that is).
  moreFromAuthor?: { count: number; show: () => void };
};

type Install = NonNullable<ReturnType<typeof installAction>>;

// Hands the card's latest release to Decky Loader's own dialog (installs leave the Updates/Discover page).
function startQuickInstall(t: TFunc, app: App, install: Install, label: string) {
  return startPluginInstall(
    t,
    app.name,
    app.repo,
    app.assets[0],
    app.latestVersion!,
    install,
    label,
    () => Navigation.NavigateBack(),
    installWarnings(app),
    {
      audited: Boolean(app.stats),
      root: app.stats?.root === true,
      prerelease: app.latestPrerelease === true,
      note: app.identityTrusted
        ? t("install.replaces", {
            name: app.pluginName ?? app.name,
            version: plainVersion(app.installedVersion),
          })
        : undefined,
    },
  );
}

// The Manage window. Its Repository button closes it from code, which doesn't give focus back to the card.
function showManage(t: TFunc, props: AppCardProps, opener: EventTarget | null) {
  const { app, onPreferenceChange } = props;
  rememberOpener(opener);
  showModal(
    <AppDetailsModal
      t={t}
      app={app}
      preference={props.preference}
      downloadDisabled={props.downloadDisabled}
      hiddenButtons={props.hiddenButtons}
      onDownload={props.onDownload}
      onPreferenceChange={(next) => onPreferenceChange(app.repo, next)}
      onUninstalled={props.onUninstalled}
      moreFromAuthor={props.moreFromAuthor}
    />,
  );
}

// Decky Loader's own switch for an installed plugin (never DeckyHub itself); undefined when there's none to offer.
function useSwitch({ app, onSwitched }: AppCardProps) {
  const [switching, setSwitching] = useState(false);
  const name = uninstallNameOf(app);
  if (!onSwitched || !name || name === "DeckyHub") return undefined;
  return {
    label: app.pluginDisabled ? ("remote.enable" as const) : ("remote.disable" as const),
    disabled: switching,
    onClick: () => {
      setSwitching(true);
      void setDeckyPluginEnabled(name, Boolean(app.pluginDisabled))
        .then(onSwitched, showError)
        .finally(() => setSwitching(false));
    },
  };
}

// The card's "..." menu, like the one in Decky Loader's plugin list.
function showCardMenu(
  t: TFunc,
  props: AppCardProps,
  pluginSwitch: ReturnType<typeof useSwitch>,
  installItem: { label: string; disabled: boolean; onSelected: () => void } | undefined,
  event: MouseEvent,
) {
  const { app, onUninstalled } = props;
  // The card's button: by the time an item is picked, the event's target is the menu.
  const opener = event.currentTarget;
  const name = uninstallNameOf(app);
  const { preference, hiddenButtons, onPreferenceChange } = props;
  const { latest, skipped, canSkip, pinned, skipToggled, pinToggled } = versionChoices(app, preference);
  const save = (next: RepoPreference) => {
    onPreferenceChange(app.repo, next);
    saveRepoSettings(app.repo, next).catch(showError);
  };
  const open = (url: string) => {
    rememberOpener(opener);
    openExternalWeb(url);
  };
  // Refreshes the release list, then has the card read it again.
  const check = () =>
    void listAppReleases(app, true).then(({ error }) =>
      error ? showError(error) : onPreferenceChange(app.repo, preference),
    );
  showContextMenu(
    <Menu label={app.name}>
      {installItem && (
        <MenuItem disabled={installItem.disabled} onSelected={installItem.onSelected}>
          {installItem.label}
        </MenuItem>
      )}
      <MenuItem onSelected={() => showManage(t, props, opener)}>{t("appcard.manage")}</MenuItem>
      {pluginSwitch && (
        <MenuItem disabled={pluginSwitch.disabled} onSelected={pluginSwitch.onClick}>
          {t(pluginSwitch.label)}
        </MenuItem>
      )}
      {!app.store && app.assets[0] && !hiddenButtons.includes("downloadZip") && (
        <MenuItem disabled={props.downloadDisabled} onSelected={() => void props.onDownload(app.assets[0])}>
          {t("settings.downloadUpdate")}
        </MenuItem>
      )}
      {!app.store && app.latestVersion && !hiddenButtons.includes("releasePage") && (
        <MenuItem
          onSelected={() =>
            open(`https://github.com/${app.repo}/releases/tag/${encodeURIComponent(app.latestVersion!)}`)
          }
        >
          {t("appcard.releasePage")}
        </MenuItem>
      )}
      {!app.store && <MenuItem onSelected={check}>{t("settings.checkUpdate")}</MenuItem>}
      {canSkip && (
        <MenuItem onSelected={() => save(skipToggled())}>
          {t(skipped ? "appcard.unskipVersion" : "appcard.skipVersion", { version: displayVersion(latest!) })}
        </MenuItem>
      )}
      {app.installedVersion && !app.store && (
        <MenuItem onSelected={() => save(pinToggled())}>
          {t(pinned ? "appcard.unpinVersion" : "appcard.pinVersion", {
            version: displayVersion(pinned ? preference.pinVersion! : app.installedVersion),
          })}
        </MenuItem>
      )}
      <MenuItem onSelected={() => open(`https://github.com/${app.repo}`)}>{t("appcard.repository")}</MenuItem>
      {name && name !== "DeckyHub" && (
        <MenuItem tone="destructive" onSelected={() => confirmUninstall(t, app, undefined, onUninstalled)}>
          {t("appcard.uninstall")}
        </MenuItem>
      )}
    </Menu>,
    opener ?? window,
  );
}

// What a card can do, shared by the Default card and the Experimental one (ExpAppCard):
// the quick Install / Update (with Y / X / Menu on it) and the "..." menu.
export function useCardActions(props: AppCardProps) {
  const { app, downloadDisabled, hiddenButtons, onDownload } = props;
  const t = useT();
  // Quick install/update to the latest release of a Decky plugin;
  // Manage still offers other versions/channels.
  const install =
    !app.store && app.latestVersion ? installAction(app, { tag: app.latestVersion, assets: app.assets }) : null;
  // Only offer Update when the card's own status says one is available.
  const isUpdate = install?.type === PLUGIN_INSTALL_TYPE.UPDATE && app.updateAvailable === true;
  // Only Update has a button on the card; Install is in the "..." menu.
  // The release check (hydrate) sets the channel. Until then an installed plugin's Update button has its place held,
  // disabled, so "..." doesn't gain a neighbour under a press.
  const checking =
    !app.store && app.channel === undefined && Boolean(app.installedVersion) && !hiddenButtons.includes("update");
  const quickAction = checking || (isUpdate && !hiddenButtons.includes("update"));
  const canInstall = install?.type === PLUGIN_INSTALL_TYPE.INSTALL && !hiddenButtons.includes("install");
  // Blocks a second tap from starting a second install while the first is handed over.
  const [installing, setInstalling] = useState(false);
  const latest = plainVersion(app.latestVersion);
  const quickLabel = t(isUpdate ? "settings.updateTo" : "appcard.installVersion", { version: latest });
  // Decky is installing it now (after its confirmation): say so until it finishes.
  const deckyInstalling = useSyncExternalStore(subscribeInstalling, () =>
    Boolean(install && isInstalling(install.name)),
  );
  const startInstall = () => {
    if (!install) return;
    setInstalling(true);
    void startQuickInstall(t, app, install, quickLabel).finally(() => setInstalling(false));
  };
  const quickButtonProps = {
    disabled: checking || installing || deckyInstalling,
    // Steam lets the D-pad land on a disabled button; this one may go away, and the focus with it.
    focusable: !checking,
    onSecondaryButton: () => showReleaseInfo(t, `${app.name} v${latest}`, app.publishedAt, app.releaseNotes),
    onSecondaryActionDescription: t("appcard.releaseInfo"),
    // X downloads the same release's ZIP instead of installing it.
    onOptionsButton:
      hiddenButtons.includes("downloadZip") || downloadDisabled || !app.assets[0]
        ? undefined
        : () => void onDownload(app.assets[0]),
    onOptionsActionDescription: t("settings.downloadUpdate"),
    // Menu opens the plugin's GitHub page, to read about it before installing.
    onMenuButton: () => openExternalWeb(`https://github.com/${app.repo}`),
    onMenuActionDescription: t("appcard.repository"),
    onClick: () => startInstall(),
  };
  // Why the quick button is disabled, shown in place of its label.
  const busyLabel = deckyInstalling ? t("status.installing") : checking ? t("settings.checkingUpdate") : undefined;
  const pluginSwitch = useSwitch(props);
  const installItem = canInstall
    ? { label: quickLabel, disabled: installing || deckyInstalling, onSelected: startInstall }
    : undefined;
  const openMenu = (event: MouseEvent) => showCardMenu(t, props, pluginSwitch, installItem, event);
  return {
    t,
    install,
    isUpdate,
    quickAction,
    QuickIcon: checking ? FaSync : FaArrowUp,
    busyLabel,
    latest,
    quickLabel,
    notes: isUpdate ? plainNotes(app.releaseNotes).replace(/\s+/g, " ") : "",
    deckyInstalling,
    accent: deckyInstalling ? colors.blue : (statusColor(app) ?? colors.accent),
    quickButtonProps,
    openMenu,
  };
}
