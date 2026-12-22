import { useState } from "react";
import { withStoreRule } from "../releases";
import { addCustomRepo, getApps, getSettings, REGISTRY_UPDATED } from "../api";
import { inInstalledList } from "../discover";
import { nameMatchesFirst, repoFromQuery } from "../sorting";
import { fetchPluginStats } from "../registryData";
import type { App, PluginStats, SearchRepo } from "../types";
import { githubFetch, githubResponseError, log, manifestName } from "../utils";

const lower = (names: Iterable<string>) => new Set([...names].map((name) => name.toLowerCase()));

// GitHub repository search for Decky plugins, and what DeckyHub already knows about each result
// (listed, installed, in the official registry, in Decky's store).
export function useRepoSearch() {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SearchRepo[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [existingRepos, setExistingRepos] = useState<Set<string>>(new Set());
  // The official registry's plugins: the ones that have audit and scan data.
  const [registryRepos, setRegistryRepos] = useState<Set<string>>(new Set());
  // Plugins Decky has installed, so a result says so before Install is pressed.
  const [installedRepos, setInstalledRepos] = useState<Set<string>>(new Set());
  const [storeApps, setStoreApps] = useState<Map<string, App>>(new Map());

  const search = async () => {
    if (!query.trim() || searching) return;
    setSearching(true);
    try {
      setSearchError(null);
      // Read fresh each search, so a repo added or removed elsewhere shows right.
      const listedApps = (await getApps()).apps;
      const existing = lower(listedApps.map((app) => app.repo));
      const choices = (await getSettings()).repoSettings;
      const ruled = await Promise.all(listedApps.map((app) => withStoreRule(app, choices?.[app.repo])));
      const storeOwned = ruled.filter((app) => app.store || app.storeRule?.blocked);
      setStoreApps(new Map(storeOwned.map((app) => [app.repo.toLowerCase(), { ...app, store: true }])));
      setExistingRepos(existing);
      setInstalledRepos(lower(listedApps.filter(inInstalledList).map((app) => app.repo)));
      setRegistryRepos(lower(listedApps.filter((app) => app.official).map((app) => app.repo)));
      // Two searches, name matches first: "deck" in the repo name (it also matches "decky-…", forks
      // included), then "decky" anywhere, which misses plugins whose README never says "decky".
      // The plugin.json check below drops the lists and guides that still match.
      // A query that names a repository is looked up directly first: GitHub's search doesn't match "owner/name".
      // Only "no such repository" is silent; anything else, a rate limit above all, is the search's error.
      const named = repoFromQuery(query);
      const direct = async (): Promise<SearchRepo[]> => {
        if (!named) return [];
        const response = await githubFetch(`https://api.github.com/repos/${named}`);
        if (response.status === 404) return [];
        if (!response.ok) throw await githubResponseError(response);
        const repo = await response.json();
        return typeof repo?.full_name === "string" ? [{ ...repo, parent: repo.parent?.full_name } as SearchRepo] : [];
      };
      const searches = [
        [`${query} deck in:name fork:true`, ""],
        [`${query} decky in:name,description,topics,readme fork:true`, "&sort=stars&order=desc"],
      ].map(async ([terms, sort]) => {
        const response = await githubFetch(
          `https://api.github.com/search/repositories?q=${encodeURIComponent(terms)}${sort}&per_page=25`,
        );
        if (!response.ok) throw await githubResponseError(response);
        return ((await response.json()).items || []) as SearchRepo[];
      });
      searches.unshift(direct());
      const seen = new Set<string>();
      // A listed plugin GitHub didn't return takes its stars and fork state from stats.json.
      const stats = await fetchPluginStats(false).catch(() => ({}) as Record<string, PluginStats>);
      // GitHub's name search can miss a listed plugin on a partial name ("legion"): add the listed
      // ones whose name or repo holds every word of the query; duplicates drop below.
      const words = query.toLowerCase().split(/\s+/).filter(Boolean);
      const listed = listedApps
        .filter((app) => {
          const text = `${app.name} ${app.repo}`.toLowerCase();
          return words.every((word) => text.includes(word));
        })
        .map((app): SearchRepo => {
          const known = stats[app.repo.toLowerCase()];
          return {
            full_name: app.repo,
            description: app.description,
            stargazers_count: known?.stars ?? undefined,
            fork: Boolean(known?.fork),
          };
        });
      const items = [...(await Promise.all(searches)).flat(), ...listed].filter(
        (repo) => !seen.has(repo.full_name.toLowerCase()) && seen.add(repo.full_name.toLowerCase()),
      );
      const plugins = await Promise.all(
        items.map((repo) => existing.has(repo.full_name.toLowerCase()) || manifestName(repo.full_name).then(Boolean)),
      );
      // Search results say a repo is a fork but not of what: ask GitHub, for the forks only.
      const found = await Promise.all(
        items
          .filter((_, index) => plugins[index])
          .map(async (repo) => {
            if (!repo.fork || repo.parent) return repo;
            const response = await githubFetch(`https://api.github.com/repos/${repo.full_name}`).catch(() => null);
            const parent = response?.ok ? (await response.json()).parent?.full_name : undefined;
            return { ...repo, parent };
          }),
      );
      setResults(nameMatchesFirst(found, query));
    } catch (error) {
      log(`Repository search failed: ${error}`);
      setSearchError(String(error));
    } finally {
      setSearching(false);
    }
  };

  // Tracks the repo (a no-op for one already listed) so its updates show up later.
  const track = async (repo: string) => {
    const result = await addCustomRepo(repo);
    if (result.added) {
      setExistingRepos((current) => new Set(current).add(repo.toLowerCase()));
      window.dispatchEvent(new Event(REGISTRY_UPDATED));
    }
    return result.added;
  };

  return {
    query,
    setQuery,
    results,
    searching,
    searchError,
    existingRepos,
    registryRepos,
    installedRepos,
    storeApps,
    search,
    track,
  };
}
