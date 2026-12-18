// The registry lists repository names, never image URLs. The requesting code supplies
// the trusted GitHub index URL, so the PNG stays on the same registry branch.
export function pluginIcons(data: unknown, indexUrl: string): Map<string, string> | null {
  if (!Array.isArray(data)) return null;
  const icons = new Map<string, string>();
  for (const repo of data) {
    if (typeof repo !== "string" || !/^[a-z0-9-]+\/[a-z0-9_.-]+$/.test(repo)) continue;
    if (repo.endsWith("/.") || repo.endsWith("/..")) continue;
    icons.set(repo, new URL("icons/" + repo + ".png", indexUrl).href);
  }
  return icons;
}
