import type { App } from "./types";

// Which of the installer's picks to offer (listed and not installed yet), and whether all of them are installed, so
// the saved list can go. A pick the loaded list doesn't have settles nothing: the list may not be complete yet.
export function sortPending(repos: string[], apps: App[]): { wanted: App[]; settled: boolean } {
  const found = repos.map((repo) => apps.find((app) => app.repo.toLowerCase() === repo.toLowerCase()));
  return {
    wanted: found.filter((app): app is App => Boolean(app) && !app?.installedVersion),
    settled: repos.length > 0 && found.every((app) => app?.installedVersion),
  };
}
