// A plugin's videos from the registry's registry/videos.json (keyed by the plugin's repo): the website's plugin pages
// list the same ones. Only YouTube links are kept, at most five, and anything malformed is left out.
export type Video = { title: string; channel: string; url: string };

const YOUTUBE = /^https:\/\/(www\.)?(youtube\.com|youtu\.be)\//;
export const MAX_VIDEOS = 5;

export function videosOf(all: Record<string, unknown> | null | undefined, repo: string): Video[] {
  const key = Object.keys(all ?? {}).find((name) => name.toLowerCase() === repo.toLowerCase());
  const items = key && Array.isArray(all?.[key]) ? (all[key] as unknown[]) : [];
  return items
    .filter(
      (item): item is Video =>
        !!item &&
        typeof item === "object" &&
        (["title", "channel", "url"] as const).every((field) => {
          const value = (item as Record<string, unknown>)[field];
          return typeof value === "string" && value !== "";
        }) &&
        YOUTUBE.test((item as Video).url),
    )
    .slice(0, MAX_VIDEOS);
}
