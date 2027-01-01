import { useState } from "react";
import { saveRepoSettings } from "../api";
import { showError } from "../notify";
import type { App, RepoPreference } from "../types";
import { chooseGithub, chooseStore } from "../version";

const channelOf = (app: App, preference: RepoPreference) => (app.prereleaseOnly ? "prerelease" : preference.channel);

// Skip and Pin as they stand for a plugin, and the preference each toggle saves. Shared by its window and its "..." menu.
export function versionChoices(app: App, preference: RepoPreference, initial: RepoPreference = preference) {
  // Skip this version: the card's newest release stops counting as an update (a plugin
  // whose release never changes its own version, say) until a newer one comes out.
  const latest = app.channel === channelOf(app, preference) ? app.latestVersion : null;
  const skipped = Boolean(latest && preference.skipVersion === latest);
  const canSkip =
    !app.storeRule?.blocked && Boolean(latest && (skipped || app.updateAvailable || initial.skipVersion === latest));
  const skipToggled = (): RepoPreference => {
    const { skipVersion: _, ...rest } = preference;
    return skipped ? rest : { ...rest, skipVersion: latest! };
  };
  // Pin: keep the installed version; no update is offered until it is unpinned.
  const pinned = Boolean(preference.pinVersion);
  const pinToggled = (): RepoPreference => {
    const { pinVersion: _, ...rest } = preference;
    return pinned ? rest : { ...rest, pinVersion: app.installedVersion! };
  };
  return { latest, skipped, canSkip, pinned, skipToggled, pinToggled };
}

// One plugin's saved preferences as its window changes them: update channel, skipped version,
// pinned version and trusted identity. Each change is saved and reported to the card behind the window.
export function useRepoPreference(
  app: App,
  initial: RepoPreference,
  onPreferenceChange: (preference: RepoPreference) => void,
) {
  const [preference, setPreference] = useState<RepoPreference>(initial);
  const channel = channelOf(app, preference);
  const change = (next: RepoPreference) => {
    setPreference(next);
    onPreferenceChange(next);
    saveRepoSettings(app.repo, next).catch(showError);
  };
  const { latest, skipped, canSkip, pinned, skipToggled, pinToggled } = versionChoices(app, preference, initial);
  const toggleSkip = () => change(skipToggled());
  const togglePin = () => change(pinToggled());
  const trust = (name: string) => change({ ...preference, trustedIdentity: name });
  const stopTrusting = () => {
    const { trustedIdentity: _, ...rest } = preference;
    change(rest);
  };
  // Where a Decky store plugin updates from. Neither choice installs anything.
  const useGithub = () => change(chooseGithub(preference));
  const useStore = () => change(chooseStore(preference));
  return {
    useGithub,
    useStore,
    preference,
    channel,
    change,
    latest,
    skipped,
    canSkip,
    toggleSkip,
    pinned,
    togglePin,
    trust,
    stopTrusting,
  };
}
