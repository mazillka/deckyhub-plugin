import type { App } from "./types";

// An installed fork is a plugin of its own: it gets its own card, and the entry it was taken for by name no longer
// counts it as installed. Nothing is offered from it until the user tracks it, since the copy names its repository
// itself. `isFork` is GitHub's answer; if it fails, the list stays as it was and the Manage window says why.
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
    listed.push({
      id: `fork-${fork}`,
      name: fork,
      repo: fork,
      category: "Custom",
      detect: { type: "decky-plugin" },
      asset: { include: [], exclude: ["source"] },
      assets: [],
      installedVersion: app.installedVersion,
      identityUnverified: true,
      uninstallName: app.uninstallName,
      declaredRepo: fork,
      untrackedForkOf: app.repo,
    } as App);
  }
  return listed;
}
