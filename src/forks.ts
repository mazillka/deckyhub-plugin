import type { App } from "./types";

// An installed fork is a plugin of its own: once GitHub confirms it is a fork of the listed one, it gets a normal card,
// and the entry it was taken for by name no longer counts it as installed. The copy names its repository itself, so
// updates come from there; every install is still confirmed. `isFork` is GitHub's answer; if it fails, the list stays
// as it was and the Manage window says why.
export async function withForks(apps: App[], isFork: (declared: string, parent: string) => Promise<string | null>) {
  const listed = [...apps];
  const added = new Set<string>();
  for (const [index, app] of apps.entries()) {
    if (!app.identityUnverified || !app.declaredRepo || app.installedElsewhere) continue;
    const fork = await isFork(app.declaredRepo, app.repo).catch(() => null);
    if (!fork) continue;
    listed[index] = { ...app, installedElsewhere: true, declaredRepo: null };
    if (added.has(fork.toLowerCase())) continue;
    added.add(fork.toLowerCase());
    // Only what describes the plugin is taken from the original: its scans and audit are about other files.
    listed.push({
      id: `fork-${fork}`,
      name: app.name,
      description: app.description,
      repo: fork,
      category: app.category,
      detect: { type: "decky-plugin" },
      asset: app.asset,
      assets: [],
      installedVersion: app.installedVersion,
      // Without a name Decky can address it by alone, it can't be updated.
      identityUnverified: !app.uninstallName,
      pluginName: app.uninstallName,
      uninstallName: app.uninstallName,
      pluginDisabled: app.pluginDisabled,
    } as App);
  }
  return listed;
}
