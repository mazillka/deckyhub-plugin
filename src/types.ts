import type { StoreRule } from "./version";

export type Asset = { name: string; url: string; size: number; sha256?: string };

export type UpdateChannel = "stable" | "prerelease";

export type App = {
  id: string;
  name: string;
  description?: string;
  repo: string;
  category: string;
  // From the official registry (not a custom repository or registry): it has a page on deckyhub.com.
  official?: boolean;
  // Another listed plugin has the same name (a fork and its original): its title says whose it is.
  sharesName?: boolean;
  releaseTagInclude?: string;
  // From the registry: known problems with this plugin itself, each with a link to its report.
  knownIssues?: { title: string; url: string }[];
  // From the registry: its author distributes it through the Decky store, so no GitHub download is offered.
  store?: boolean;
  // From the registry's `store` with `githubUpdates`: the Decky store is the default source, and the user may choose
  // GitHub.
  storeListed?: boolean;
  asset: { include: string[]; exclude: string[] };
  installedVersion?: string | null;
  detect?: { type: string; names?: string[] };
  // Installed Decky plugin's own manifest name (decky-plugin detection only).
  pluginName?: string | null;
  // Set when identityUnverified: the one name Decky Loader can remove it by (see apps.py).
  uninstallName?: string | null;
  // Switched off in Decky Loader: hydrate offers no updates for it.
  pluginDisabled?: boolean;
  // The user chose to trust an unverified plugin (RepoPreference.trustedIdentity): hydrate treats it as verified.
  identityTrusted?: boolean;
  identityUnverified?: boolean;
  // The copy this card matches by name names another listed plugin's repository (see apps.py).
  installedElsewhere?: boolean;
  // Set when identityUnverified: the unlisted repository the installed copy says it comes from (see apps.py).
  declaredRepo?: string | null;
  /** Set on the card made for an installed fork nobody tracks yet: the repository it is a fork of. */
  untrackedForkOf?: string;
  latestVersion?: string | null;
  // Whether the hydrated card asset comes from a prerelease, independent of the user's filter preference.
  latestPrerelease?: boolean;
  publishedAt?: string | null;
  releaseUrl?: string | null;
  releaseNotes?: string;
  assets: Asset[];
  updateAvailable?: boolean | null;
  // Set for a plugin the stable Decky store lists (storeRule in version.ts).
  storeRule?: StoreRule;
  // A GitHub release newer than the store's, while the store is the update source (githubOffer in version.ts): told,
  // never counted as an update. dismissed: the user chose to stay on the store (or pinned it, or turned notices off).
  githubOffer?: { tag: string; version: string; prerelease: boolean; dismissed: boolean };
  // Pinned by the user (hydrate): its updates are hidden.
  pinned?: boolean;
  // From the registry's stats.json (fetchPluginStats); absent for repos it doesn't list.
  stats?: PluginStats;
  // The virus scan report for the ZIP the card installs (Discover only; null: not scanned yet).
  scan?: VirusScan | null;
  // The scan reports couldn't be loaded: unknown, so scan is left out and the card says so.
  scanUnavailable?: boolean;
  virusTotal?: { state: string; flagged?: number; total?: number } | null;
  metaDefender?: { state: string; flagged?: number; total?: number } | null;
  error?: string | null;
  channel?: UpdateChannel;
  // No stable release at all: the card follows its pre-releases whatever the saved channel (hydrate).
  prereleaseOnly?: boolean;
  // The installed version's release, when it's among the recent ones (hydrate), and the
  // stats.json audit that covers it (see installedRelease).
  installedAssets?: Asset[];
  installedAudit?: "stable" | "prerelease";
  // What flagged the installed version itself (installedRisk): any virus scan, audit warnings.
  installedRisk?: { threat: boolean; warnings: string[] };
};

// A plugin's line in the registry's stats.json: all-time downloads, GitHub stars,
// when the release Discover shows came out, whether its plugin.json asks for root, and
// what Decky Extended Plugins' audit warns about in it (and in a newer pre-release, if any),
// for a fork, the owner/name of the repo it was forked from, and the AI coding assistant
// files (CLAUDE.md, AGENTS.md, .cursorrules...) in its repository, if any.
type StoreStats = { downloads: number; versions?: string[]; activity?: { downloads: number; updates: number } };

// One of the links in a repository's FUNDING.yml, as GitHub resolves it.
export type FundingLink = { platform: string; url: string };

export type PluginStats = {
  downloads?: number;
  // GitHub downloads in the last 7 days. Missing until the registry has a count from a week ago.
  downloadsWeek?: number;
  stars?: number | null;
  updated?: string | null;
  root?: boolean | null;
  fork?: string;
  // The Decky store lists a plugin of this name (matched by name): its legacy download count,
  // plus optional activity counters from listings with both valid endpoint lists.
  store?: StoreStats;
  ai?: string[];
  // When the GitHub repository was created (a fork: when it was forked).
  created?: string;
  // The plugin's own code updates it (the registry reviewed where): around Decky Loader's installer ("own") or
  // through it ("decky"). Missing when none was found, which proves nothing.
  selfUpdate?: string;
  // Where the self-update check matched (file and line) on the default branch.
  selfUpdateSigns?: string[];
  // Why the registry says it is deprecated: the repository is archived ("archived"), its author says so ("author") or
  // the registry's maintainers marked it ("registry"); where to read that; and the repository named as its
  // replacement, if one is. Missing proves nothing.
  deprecated?: string;
  deprecatedUrl?: string;
  replacedBy?: string;
  // The repository ships Rust code (a Cargo.toml or rust-toolchain file in it).
  rust?: boolean;
  // The links in the repository's .github/FUNDING.yml, where its author takes support. Missing when it has none.
  funding?: FundingLink[];
  // Up to four https addresses of pictures in the repository's README: the author's own, nobody checks them.
  screenshots?: string[];
  warnings?: string[];
  prereleaseWarnings?: string[];
};

// Warnings from Decky Extended Plugins' audit (the registry's build_release_index.py picks
// them), explained in Discover's legend. Blocked is red; the rest look like Runs as root.
export const AUDIT_WARNINGS = [
  "blocked",
  "private-data",
  "persistence",
  "not-in-source",
  "obfuscated",
  "no-tls-check",
  "runs-downloads",
  "vulnerable",
] as const;
export type AuditWarning = (typeof AUDIT_WARNINGS)[number];
export const isAuditWarning = (key: string): key is AuditWarning => (AUDIT_WARNINGS as readonly string[]).includes(key);
// Select warnings for the actual release when hydration or a release picker identifies it.
export const installWarnings = (app: App, prerelease = app.latestPrerelease): string[] => {
  if (prerelease === false) return [...(app.stats?.warnings ?? [])];
  if (prerelease === true) {
    // Without a stable release, `warnings` describes the prerelease-only card release.
    return app.prereleaseOnly ? [...(app.stats?.warnings ?? [])] : [...(app.stats?.prereleaseWarnings ?? [])];
  }
  // Older or unhydrated app data has no release identity. Preserve the previous warning coverage.
  return [
    ...(app.stats?.warnings ?? []),
    ...(app.channel === "prerelease" ? (app.stats?.prereleaseWarnings ?? []) : []),
  ];
};

// One scanner's verdict on a plugin ZIP. found lists what it matched (infected), or for
// ClamAV the size limit it hit (incomplete); reason says why a scan failed (error) or,
// for YARA, which files it couldn't look at (incomplete), in English from the registry.
export type ScanVerdict = {
  result: "clean" | "infected" | "incomplete" | "error";
  found?: string[];
  reason?: string;
  engine?: string;
  signatures?: string;
  scannedAt?: string;
};

// One plugin ZIP's line in the registry's scans.json (fetchVirusScans): ClamAV's verdict
// at the top (all DeckyHub releases read it), YARA's under yara (absent until YARA has
// scanned the ZIP, and in reports from before the registry ran YARA).
export type IndependentAudit = {
  result: "complete" | "incomplete" | "error";
  root: boolean | null;
  findings: {
    rule:
      | "no-tls-check"
      | "runs-downloads"
      | "sensitive_file_read"
      | "persistence_crontab"
      | "persistence_systemd_enable"
      | "privilege_setuid"
      | "privilege_sudoers";
    path: string;
    line: number;
  }[];
  source?: {
    result: "complete" | "incomplete" | "error";
    findings: { rule: "source_path_missing" | "source_file_differs"; path: string }[];
    tag?: string;
    reason?: string;
  };
  dependencies?: {
    result: "complete" | "incomplete" | "error";
    packages: { ecosystem: string; name: string; version: string; source: string }[];
    findings: { ecosystem: string; name: string; version: string; id: string }[];
    issues: string[];
    binaries?: { path: string; size: number; format: string }[];
  };
  // Whether GitHub holds a signed build attestation for the ZIP from the plugin's own repository: verified (which
  // workflow built it, from which ref and commit), none (the author published none) or error. Missing: not checked yet.
  provenance?: {
    result: "verified" | "none" | "error";
    workflow?: string;
    ref?: string;
    commit?: string;
    run?: string;
    reason?: string;
  };
  // Internet hosts and paths outside Decky's folders named in the plugin's own code, first place each was found.
  // Signs of what the code may reach, not proof. Missing: not checked yet.
  hosts?: { host: string; path: string; line: number }[];
  outside?: { target: string; path: string; line: number }[];
  scannedAt: string;
};
export type VirusScan = ScanVerdict & {
  sha256?: string;
  yara?: ScanVerdict;
  audit?: IndependentAudit;
  unverifiedMatch?: boolean;
};

// Manage-window buttons that Display Settings can hide.
export type HideableButton = "downloadZip" | "install" | "update" | "releasePage";

// Quick Access' UI Style: the classic look, or the Experimental redesign.
// "v2": Experimental V2, the two-pane list and detail layout (src/components/v2/).
export type UiStyle = "default" | "experimental" | "v2";

export type Settings = {
  overwriteExisting: boolean;
  // Save a plugin's settings before updating, reinstalling or removing it (backups.py).
  backupBeforeChange: boolean;
  updateChannel: UpdateChannel;
  registryChannel: UpdateChannel;
  language: string;
  // 0: Auto, as many as the window's width fits (src/columns.ts).
  columnsPerRow: 0 | 1 | 2 | 3 | 4;
  githubToken: string;
  density: "default" | "compact" | "large";
  showPluginIcons: boolean;
  haptics: boolean;
  navSound: boolean;
  quickAccessTab: boolean;
  hideSupport: boolean;
  hideRemoteWhenOff: boolean;
  // Tell about GitHub releases newer than the Decky store's (off: say nothing). Installs nothing either way.
  storeGithubNotices?: boolean;
  // Show the registry's machine translations of plugin descriptions and release notes (off: English).
  machineTranslations?: boolean;
  uiStyle: UiStyle;
  hiddenButtons: HideableButton[];
  remoteInstall?: boolean;
  repoSettings?: Record<string, RepoPreference>;
  customRepos?: string[];
  customRegistries?: string[];
};

export type Download = {
  state: string;
  filename?: string;
  repo?: string;
  received?: number;
  total?: number;
  path?: string;
  error?: string;
};

// githubSignIn: this build can offer the GitHub device-code sign-in (it needs an OAuth app's Client ID).
export type DeckyHubInfo = { version: string; downloadDir: string; githubSignIn?: boolean };

export type DeckyHubRelease = {
  version?: string;
  asset?: Asset;
  publishedAt?: string | null;
  notes?: string;
  error?: string;
};

export type DeckyHubReleaseOption = {
  tag: string;
  prerelease: boolean;
  publishedAt: string | null;
  asset?: Asset;
  url: string;
  notes?: string;
};

export type AppReleaseOption = {
  tag: string;
  pluginVersion?: string;
  prerelease: boolean;
  publishedAt: string | null;
  url: string;
  notes?: string;
  assets: Asset[];
};

export type View = "updates" | "discover" | "installed";

// parent: the repository a fork was made from, when GitHub said.
export type SearchRepo = {
  full_name: string;
  description?: string;
  stargazers_count?: number;
  fork?: boolean;
  parent?: string;
};

// skipVersion: a release tag the user chose to skip; that release stops counting as an update.
// pinVersion: the version the plugin is pinned at; while it is set no update is offered for it.
export type RepoPreference = {
  channel: "stable" | "prerelease";
  skipVersion?: string;
  pinVersion?: string;
  // The Decky name of an unverified plugin the user chose to trust: it then updates like a verified one.
  trustedIdentity?: string;
  // A Decky store plugin the user chose to update from GitHub through DeckyHub. Missing: the store is the source.
  storeSource?: "github";
  // The user chose to stay on the store: don't tell them about its newer GitHub releases.
  storeKeep?: boolean;
};

export type RemoteInstallRequest = {
  id: string;
  pluginId: string | null;
  releaseTag?: string | null;
  ownerName: string;
  status: string;
  action?: "install" | "update" | "uninstall" | "enable" | "disable";
  repo?: string | null;
  pluginName?: string | null;
  installedVersion?: string | null;
  // enable / disable: the Decky Loader names of the plugins to switch (a whole pack in one request).
  pluginNames?: string[];
};

export type RemoteInstallStatus = {
  enabled: boolean;
  active: boolean;
  address?: string | null;
  deviceName?: string | null;
  fingerprint?: string | null;
  error?: string | null;
  pairingCode?: string | null;
  // Seconds the pairing code has left.
  pairingExpiresIn?: number | null;
  pairings: { id: string; name: string }[];
  devices: { id: string; name: string; trusted?: boolean }[];
  requests: RemoteInstallRequest[];
  // Approved requests from trusted browsers; this device runs them without asking.
  trustedRequests?: RemoteInstallRequest[];
  // The last browsers that reached the device, newest first (seconds ago), to tell a blocked network from a refused one.
  connections?: { peer: string; what: "connected" | "session" | "refused" | "closed"; ago: number }[];
};
