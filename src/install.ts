import { backupPluginSettings, getSettings, recordChange, stageInstall, type HistoryAction } from "./api";
import { showInstallDownloadModal } from "./components/DownloadProgress";
import { type TFunc } from "./i18n/en";
import { log } from "./log";
import { tr } from "./translate";
import { type Asset } from "./types";
import { compareVersions, displayVersion, normalizeVersion, releaseVersion } from "./version";
import { needsFreshInstall, PLUGIN_INSTALL_TYPE } from "./installRules";
export * from "./installRules";
import { callDeckyLoader } from "./deckyLoader";
import { deckyName } from "./deckyName";
import { manifestName } from "./github";
import { confirmDeckyPrompt, traceDeckyInstall } from "./deckyInstallEvents";

// Shared by both version pickers: label each release with "v" plus
// an "(installed)"/"(latest)" suffix — items[0] is the newest since every
// release-list fetch above sorts by publish date before returning.
export function buildVersionOptions<T extends { tag: string; pluginVersion?: string }>(
  items: T[],
  installedVersion: string | null | undefined,
  t: TFunc,
): { data: string; label: string }[] {
  return items.map((item) => {
    const cmp = installedVersion ? compareVersions(releaseVersion(item), installedVersion) : null;
    const isInstalled =
      Boolean(installedVersion) &&
      (cmp === null ? normalizeVersion(item.tag) === normalizeVersion(installedVersion!) : cmp === 0);
    const isLatest = items[0]?.tag === item.tag;
    const suffix = isInstalled
      ? ` (${t("settings.installedLabel")})`
      : isLatest
        ? ` (${t("settings.latestLabel")})`
        : "";
    return { data: item.tag, label: `${displayVersion(item.tag)}${suffix}` };
  });
}

// Saves the plugin's settings first (backups.py), unless turned off in Settings: Decky deletes a removed
// plugin's settings, and a bad update can spoil them. Whatever goes wrong here never stops the change itself.
async function backUpFirst(...names: string[]) {
  try {
    if ((await getSettings()).backupBeforeChange === false) return;
    for (const name of names) {
      const result = await backupPluginSettings(name);
      if (result.error) log(`Couldn't back up ${name}'s settings: ${result.error}`);
    }
  } catch (error) {
    log(`Backing up before the change failed: ${error}`);
  }
}

// Decky Loader's install types as the history names them, indexed by PLUGIN_INSTALL_TYPE.
const HISTORY_ACTIONS: HistoryAction[] = ["install", "reinstall", "update", "downgrade"];

// Notes the change in the install history (history.py) before it starts, so the installed version it
// replaces is still readable. Whatever goes wrong here never stops the change itself.
async function noteChange(action: HistoryAction, name: string, repo: string, to: string | null) {
  try {
    await recordChange(action, name, repo, to);
  } catch (error) {
    log(`Noting the change in the history failed: ${error}`);
  }
}

// Hands a release ZIP to Decky Loader's own installer — the route the Decky
// Store uses. The loader shows its native confirm/progress dialog and does the
// SHA-256 check and install itself. DeckyHub's backend downloads the ZIP first
// (stage_install in py_modules/deckyhub/downloads.py: Decky's own download of a GitHub URL can hang) and
// Decky reads it as file://.
// Its progress window stays open, spinning once the ZIP is in, until `handedOver`
// settles (Decky's dialog is up, or it failed); without one, until it's staged.
async function stageArtifact(asset: Asset, repo: string, handedOver?: Promise<void>) {
  const jobId = `install-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const staged = stageInstall(asset, repo, jobId);
  showInstallDownloadModal(tr, jobId, asset.name, asset.size, handedOver ?? staged);
  const { path, url, source, error } = await staged;
  // A loader that needs the https:// address (stage_install); `source` only for DeckyReloaded.
  if (url) return { artifact: url, source };
  if (!path) throw new Error(error);
  return { artifact: `file://${path}` };
}

// A promise and the function that settles it, for stageArtifact's handedOver.
function handOff() {
  let done = () => {};
  const handedOver = new Promise<void>((resolve) => (done = resolve));
  return { handedOver, done };
}

// Every install path asks here for the name to hand Decky (see deckyName).
export const deckyNameOf = (repo: string, name: string) => deckyName(repo, name, manifestName);

export async function installDeckyPlugin(
  asset: Asset,
  repo: string,
  pluginName: string,
  version: string,
  installType: 0 | 1 | 2 | 3,
  // A trusted browser's request: confirm Decky Loader's own install prompt for this plugin
  // too, since the device owner already chose to trust that browser.
  confirmForUser = false,
) {
  const { handedOver, done } = handOff();
  let stopConfirming = () => {};
  try {
    // Before any uninstall, so a failed download leaves the plugin as it was.
    const { artifact, source } = await stageArtifact(asset, repo, handedOver);
    if (installType !== PLUGIN_INSTALL_TYPE.INSTALL) await backUpFirst(pluginName);
    await noteChange(HISTORY_ACTIONS[installType], pluginName, repo, version);
    if (needsFreshInstall(pluginName, installType)) {
      await uninstallDeckyPlugin(pluginName, false);
      log(`Decky Loader uninstalled ${pluginName} before a fresh install`);
      installType = PLUGIN_INSTALL_TYPE.INSTALL;
    }
    traceDeckyInstall(pluginName, version);
    const loaderVersion = normalizeVersion(displayVersion(version));
    // Only once the ZIP is staged, and only for this very file, so no other prompt for the
    // same plugin (a manual install started meanwhile, say) is answered for the user.
    if (confirmForUser) stopConfirming = confirmDeckyPrompt(pluginName, loaderVersion, asset.sha256 ?? "");
    const result = await callDeckyLoader(
      "utilities/install_plugin",
      artifact,
      pluginName,
      loaderVersion,
      asset.sha256 ?? "",
      installType,
      // Decky Loader's own route takes no sixth argument and would fail on one.
      ...(source ? [source] : []),
    );
    log(`Decky Loader install_plugin ${pluginName} accepted, waiting for confirm/progress`);
    return result;
  } finally {
    done();
    window.setTimeout(stopConfirming, 60_000);
  }
}

// Several updates (or, with installType INSTALL, new plugins) in one go: Decky Loader shows
// one confirm dialog listing them all and installs them in order. An item's own installType wins (a restored
// pack mixes installs with version changes). Fresh-install plugins need their uninstall
// first, so callers leave them out.
export async function updateDeckyPlugins(
  updates: { asset: Asset; repo: string; name: string; version: string; installType?: 0 | 1 | 2 | 3 }[],
  installType: 0 | 2 = PLUGIN_INSTALL_TYPE.UPDATE,
) {
  // One at a time, so a single progress window shows at once; the last one
  // stays up until Decky's dialog is.
  const { handedOver, done } = handOff();
  try {
    const staged: Awaited<ReturnType<typeof stageArtifact>>[] = [];
    for (const [index, { asset, repo }] of updates.entries())
      staged.push(await stageArtifact(asset, repo, index === updates.length - 1 ? handedOver : undefined));
    const changed = updates.filter((update) => (update.installType ?? installType) !== PLUGIN_INSTALL_TYPE.INSTALL);
    await backUpFirst(...changed.map(({ name }) => name));
    for (const { name, repo, version, installType: own } of updates)
      await noteChange(HISTORY_ACTIONS[own ?? installType], name, repo, version);
    for (const { name, version } of updates) traceDeckyInstall(name, version);
    return await callDeckyLoader(
      "utilities/install_plugins",
      updates.map(({ asset, name, version, installType: own }, index) => ({
        ...staged[index],
        name,
        version: normalizeVersion(displayVersion(version)),
        hash: asset.sha256 ?? "",
        install_type: own ?? installType,
      })),
    );
  } finally {
    done();
  }
}

// Decky Loader's uninstall deletes the plugin's folder and its settings right
// away, with no dialog of its own — callers must confirm first.
export async function uninstallDeckyPlugin(pluginName: string, backUp = true) {
  if (backUp) await backUpFirst(pluginName);
  const result = await callDeckyLoader("utilities/uninstall_plugin", pluginName);
  // Not for the removal before a fresh install (backUp is false there): that one is part of the install.
  if (backUp) await noteChange("remove", pluginName, "", null);
  return result;
}

// Decky Loader's own switch for a plugin: it stops or starts the plugin and remembers the choice (nothing is deleted).
export const setDeckyPluginEnabled = (pluginName: string, enabled: boolean) =>
  callDeckyLoader(enabled ? "utilities/enable_plugin" : "utilities/disable_plugin", pluginName);

export function installTypeLabel(
  t: TFunc,
  type: number,
  version: string,
  updateLabel = t("settings.updateTo", { version }),
) {
  return type === PLUGIN_INSTALL_TYPE.INSTALL
    ? t("appcard.installVersion", { version })
    : type === PLUGIN_INSTALL_TYPE.REINSTALL
      ? t("settings.reinstallTo", { version })
      : type === PLUGIN_INSTALL_TYPE.DOWNGRADE
        ? t("settings.downgradeTo", { version })
        : updateLabel;
}
