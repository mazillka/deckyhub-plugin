import type { ReactNode } from "react";
import { authorSearch, ownerOf } from "../author";
import { AppCard } from "../components/AppCard";
import { ExpAppCard } from "../components/experimental/ExpAppCard";
import { compareBy, downloadsWeekOf, type SortOrder } from "../sorting";
import type { App, Asset, HideableButton, RepoPreference, View } from "../types";
import type { useAppActions } from "./useAppActions";
import type { useBrowseState } from "./useBrowseState";

// How a page draws its plugins: each card's props, a card, and a grid of cards.
export function useCards(o: {
  view: View;
  fullPage?: View;
  experimental: boolean;
  apps: App[];
  repoPreferences: Record<string, RepoPreference>;
  hiddenButtons: HideableButton[];
  browse: ReturnType<typeof useBrowseState>;
  actions: ReturnType<typeof useAppActions>;
  reload: () => void;
}) {
  const { view, fullPage, apps, browse, actions } = o;
  const Card = o.experimental ? ExpAppCard : AppCard;
  // Discover's Manage window offers the rest of the plugin's author: the search narrowed to them, over every plugin.
  const moreFromAuthor = (app: App) =>
    view === "discover" && fullPage
      ? {
          count: apps.filter((other) => ownerOf(other) === ownerOf(app)).length,
          show: () => {
            browse.setInstalledFilter("All");
            browse.setCategoryFilter("");
            browse.setQuery(authorSearch(app));
            browse.setBrowsing(true);
          },
        }
      : undefined;
  const cardProps = (app: App) => ({
    app,
    preference: o.repoPreferences[app.repo] ?? { channel: "stable" as const },
    downloadDisabled: actions.downloading,
    hiddenButtons: o.hiddenButtons,
    onDownload: (asset: Asset) => actions.startDownload(asset, app.repo),
    onPreferenceChange: actions.changeAppPreference,
    onUninstalled: o.reload,
    onSwitched: o.reload,
  });
  const renderCard = (app: App): ReactNode => <Card {...cardProps(app)} moreFromAuthor={moreFromAuthor(app)} />;
  // A shelf is a few rows.
  const shelfSize = 4;
  // Rising this week lists only plugins downloaded this week, so it stays empty (and hidden) until the registry has a week of counts.
  const shelf = (order: SortOrder, size = shelfSize) =>
    apps
      .filter((app) => order !== "rising" || (downloadsWeekOf(app.stats) ?? 0) > 0)
      .sort((a, b) => compareBy(order, a, b, apps) || compareBy("az", a, b, apps))
      .slice(0, size);
  return { cardProps, renderCard, shelf };
}
