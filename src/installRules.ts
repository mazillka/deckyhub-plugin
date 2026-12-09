import { type App, type Asset } from "./types";
import { compareVersions, releaseVersion, storeAllows } from "./version";

// Which install Decky Loader's installer gets for a release: pure, so the unit tests run it.

// Decky Loader's PluginInstallType enum (backend enums.py) — passed to the
// global `utilities/install_plugin` route to tell its native installer what
// kind of operation this is.
export const PLUGIN_INSTALL_TYPE = { INSTALL: 0, REINSTALL: 1, UPDATE: 2, DOWNGRADE: 3 } as const;

export function resolveDeckyHubInstallType(latestVersion: string, installedVersion: string): 1 | 2 | 3 {
  const cmp = compareVersions(latestVersion, installedVersion) ?? 1;
  return cmp > 0 ? PLUGIN_INSTALL_TYPE.UPDATE : cmp < 0 ? PLUGIN_INSTALL_TYPE.DOWNGRADE : PLUGIN_INSTALL_TYPE.REINSTALL;
}

// Plugins that are uninstalled first and then installed fresh instead of
// updated in place. Decky Loader's in-place update uninstalls the old version
// mid-install, which turns its file watcher back on: the watcher starts the new
// version while it's still being installed, and the installer then stops that
// copy seconds into its startup. Unifideck hangs there, and Decky grew to 9.6 GB
// and froze the Deck. A fresh install keeps the watcher off throughout.
const FRESH_INSTALL_PLUGINS = ["Unifideck"];

export const needsFreshInstall = (pluginName: string, installType: number) =>
  installType !== PLUGIN_INSTALL_TYPE.INSTALL && FRESH_INSTALL_PLUGINS.includes(pluginName);

// What the Manage window can hand to Decky Loader's installer for the selected
// release, if anything: "Update" for an installed Decky plugin when
// the release is newer, "Install" for a registry Decky plugin that isn't
// installed yet. A fresh install has no installed manifest to name it, so it
// uses the detection rule's first name (the plugin's manifest name).
// Releases without a GitHub checksum (assets uploaded before mid-2025) can
// still be installed; Decky Loader skips verification for an empty hash.
export function installAction(
  app: App,
  release: { tag: string; pluginVersion?: string; assets: Asset[] },
): { type: 0 | 1 | 2 | 3; name: string } | null {
  if (!release.assets[0] || app.identityUnverified || !storeAllows(app, release)) return null;
  if (app.pluginName)
    return {
      type: resolveDeckyHubInstallType(releaseVersion(release), app.installedVersion ?? ""),
      name: app.pluginName,
    };
  if (!app.installedVersion && app.detect?.type === "decky-plugin")
    return { type: PLUGIN_INSTALL_TYPE.INSTALL, name: app.detect.names?.[0] ?? app.name };
  return null;
}

// Install or update an unverified plugin on the user's say-so: the one name Decky can address it by
// (uninstallName), which the confirmation names. Only offered where that name is unambiguous.
export function unverifiedInstallAction(
  app: App,
  release: { tag: string; pluginVersion?: string; assets: Asset[] },
): { type: 0 | 1 | 2 | 3; name: string } | null {
  if (app.storeRule?.blocked) return null;
  if (!app.identityUnverified || !app.uninstallName || !app.installedVersion || !release.assets[0]) return null;
  return {
    type: resolveDeckyHubInstallType(releaseVersion(release), app.installedVersion),
    name: app.uninstallName,
  };
}
