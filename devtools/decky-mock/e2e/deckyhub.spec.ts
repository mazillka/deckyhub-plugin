import { expect, test, type Page, type Route } from "@playwright/test";
import { fileURLToPath } from "node:url";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";

const deckyHubVersion = JSON.parse(readFileSync(new URL("../../../package.json", import.meta.url), "utf8")).version;
const deckyHubTag = `v${deckyHubVersion}`;

// Tags just above and below the installed version, derived from whatever the
// real installed version happens to be so they stay valid across version
// bumps. An installed "1.0.3-rc.3" gets its rc siblings ("-rc.2"/"-rc.4");
// a stable version (rc siblings of it would all be older) gets a far-future
// and a far-past rc pair instead.
const rcMatch = deckyHubVersion.match(/^(.*-rc\.)(\d+)$/);
const olderRcTag = rcMatch ? `v${rcMatch[1]}${Number(rcMatch[2]) - 1}` : "v0.0.1-rc.1";
const newerRcTag = rcMatch ? `v${rcMatch[1]}${Number(rcMatch[2]) + 1}` : "v999.0.0-rc.2";

const release = {
  tag_name: "plugin-v1.2.3",
  html_url: "https://github.com/example/project/releases/tag/plugin-v1.2.3",
  assets: Array.from({ length: 5 }, (_, index) => ({
    name: `mako-decky-${index + 1}.zip`,
    browser_download_url: `https://github.com/example/project/releases/download/plugin-v1.2.3/mako-decky-${index + 1}.zip`,
    size: 1024,
  })),
};

const mock = (page: Page) => page.frameLocator("iframe");

// GET /repos/eugeniosegala/MAKO/releases with one checksummed ZIP per release.
const makoRelease = (tag: string, sha256: string, day = "01") => ({
  tag_name: tag,
  prerelease: false,
  draft: false,
  published_at: `2026-01-${day}T00:00:00Z`,
  html_url: `https://github.com/eugeniosegala/MAKO/releases/tag/${tag}`,
  assets: [
    {
      name: "mako-decky.zip",
      browser_download_url: `https://github.com/eugeniosegala/MAKO/releases/download/${tag}/mako-decky.zip`,
      size: 1024,
      digest: `sha256:${sha256}`,
    },
  ],
});
const RELEASE_INDEX_URL = "https://raw.githubusercontent.com/mazillka/deckyhub-registry/release-index/releases.json";
const METADEFENDER_URL =
  "https://raw.githubusercontent.com/mazillka/deckyhub-registry/metadefender-reports/reports.json";
const PLUGIN_STATS_URL = "https://raw.githubusercontent.com/mazillka/deckyhub-registry/release-index/stats.json";
// What the DeckyHub window's Registry Channel: Pre-release reads instead (the registry's develop branch).
const PRERELEASE_STATS_URL =
  "https://raw.githubusercontent.com/mazillka/deckyhub-registry/release-index-develop/stats.json";
// The registry's ClamAV reports, keyed by download URL (both Registry channels read this one).
const VIRUS_SCANS_URL = "https://raw.githubusercontent.com/mazillka/deckyhub-registry/virus-scans/scans.json";
const mockVirusScans = (page: Page, files: Record<string, unknown>) =>
  page.route(VIRUS_SCANS_URL, (route) => route.fulfill({ json: { generatedAt: new Date().toISOString(), files } }));
const mockMakoReleases = (page: Page, releases: unknown[]) =>
  page.route("https://api.github.com/repos/eugeniosegala/MAKO/releases**", (route) =>
    route.fulfill({ json: releases }),
  );

// GET /repos/mazillka/deckyhub-plugin/releases with one checksummed DeckyHub ZIP per release.
const DECKYHUB_RELEASES = "https://github.com/mazillka/deckyhub-plugin/releases";
const deckyHubZipUrl = (tag: string) => `${DECKYHUB_RELEASES}/download/${tag}/DeckyHub-${tag}.zip`;
const deckyHubRelease = (
  tag: string,
  { sha = "a", prerelease = false, publishedAt }: { sha?: string; prerelease?: boolean; publishedAt?: string } = {},
) => ({
  tag_name: tag,
  prerelease,
  draft: false,
  ...(publishedAt && { published_at: publishedAt }),
  html_url: `${DECKYHUB_RELEASES}/tag/${tag}`,
  assets: [
    { name: `DeckyHub-${tag}.zip`, browser_download_url: deckyHubZipUrl(tag), digest: `sha256:${sha.repeat(64)}` },
  ],
});
// What Decky receives once DeckyHub has staged a release ZIP (see dev-server.py's stage_install).
const localZip = (url: string) => `file:///deckyhub-installs/${url.split("/").pop()}`;
const mockDeckyHubReleases = (page: Page, releases: unknown[]) =>
  page.route("https://api.github.com/repos/mazillka/deckyhub-plugin/releases?per_page=20", (route) =>
    route.fulfill({ json: releases }),
  );

// Stand-in for Decky Loader in the plugin frame: window.DeckyBackend records
// calls in __installCalls and relays events sent with emit(); DeckyPluginLoader
// records the plugins it's asked to import in __imports.
const recordInstalls = (page: Page) =>
  page.addInitScript(() => {
    const calls: unknown[][] = [];
    const imports: string[] = [];
    const listeners: Record<string, ((...args: unknown[]) => void)[]> = {};
    Object.assign(window, {
      __installCalls: calls,
      __imports: imports,
      __emit: (event: string, ...args: unknown[]) =>
        [...(listeners[event] ?? [])].forEach((listener) => listener(...args)),
      DeckyPluginLoader: { importPlugin: async (name: string) => void imports.push(name) },
      DeckyBackend: {
        // Settles once __holdInstall does, if a test set one (Decky's dialog still coming).
        call: async (...args: unknown[]) => {
          calls.push(args);
          await (window as unknown as { __holdInstall?: Promise<void> }).__holdInstall;
        },
        addEventListener: (event: string, listener: (...args: unknown[]) => void) =>
          void (listeners[event] ??= []).push(listener),
        removeEventListener: (event: string, listener: (...args: unknown[]) => void) =>
          void (listeners[event] = (listeners[event] ?? []).filter((item) => item !== listener)),
      },
    });
  });
const pluginFrame = (page: Page) => page.frames().find((candidate) => candidate !== page.mainFrame())!;
const emit = (page: Page, event: string, name: string) =>
  pluginFrame(page).evaluate(
    ([event, name]) => (window as unknown as { __emit: (event: string, name: string) => void }).__emit(event, name),
    [event, name] as const,
  );

const BRIDGE_URL = "http://127.0.0.1:8643";

// Round-trips a request straight to the dev-server bridge (bypassing the
// app's own UI), used to seed or reset state — most often settings.json,
// which is a REAL SHARED FILE on disk across every test run and interactive
// preview session. Always await this before the test that used it finishes,
// since an unawaited call races Playwright's own page teardown.
// Discover opens on its shelves; tests of the whole list tap the All plugins chip.
// A query narrows it to the cards a test needs, since the list shows a page at a time.
// Opens a Settings tab (Steam's Tabs; L1 / R1 on a Deck).
async function settingsTab(page: Page, name: string) {
  await mock(page).getByRole("tab", { name, exact: true }).click();
}

// All plugins, with its Filters open (Status, Category, Sort, Then by).
async function browseAll(page: Page, query?: string) {
  await mock(page)
    .getByRole("button", { name: /^All plugins/ })
    .click();
  await mock(page)
    .getByRole("button", { name: /^Filters/ })
    .click();
  if (query) await mock(page).getByLabel("Search").fill(query);
}

function bridgeCall(page: Page, route: string, ...args: unknown[]) {
  return page.evaluate(
    ([bridge, route, args]) =>
      fetch(bridge, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ route, args }),
      }).then((res) => res.json()),
    [BRIDGE_URL, route, args] as const,
  );
}

// A run interrupted mid-test can leave a seeded plugin behind, which would
// show as installed to every later test; clear them before starting.
test.beforeAll(async ({ request }) => {
  const plugins = new URL("../.dev-data/plugins/", import.meta.url);
  mkdirSync(plugins, { recursive: true });
  for (const dir of readdirSync(plugins))
    if (dir.startsWith("e2e-"))
      rmSync(new URL(`${dir}/`, plugins), { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  // A fresh bridge (each CI shard) is still downloading the official list when its first
  // test starts, whichever test that is: wait for it once, so no test sees an empty registry.
  await expect
    .poll(
      async () => {
        const response = await request.post(BRIDGE_URL, {
          data: { route: "get_apps", args: [] },
          headers: { Origin: "http://127.0.0.1:5183" },
        });
        return response.ok() ? ((await response.json()).result?.apps ?? []).length : 0;
      },
      { timeout: 60_000 },
    )
    .toBeGreaterThan(0);
  // Some tests save another style; make sure the run starts on Default (a fresh settings.json does too).
  const headers = { Origin: "http://127.0.0.1:5183" };
  const current = (
    await (await request.post(BRIDGE_URL, { data: { route: "get_settings", args: [] }, headers })).json()
  ).result;
  await request.post(BRIDGE_URL, {
    data: { route: "save_settings", args: [{ ...current, uiStyle: "default" }] },
    headers,
  });
});

test.beforeEach(async ({ page }) => {
  // The Manage window folds the scan report, the version menus and the release notes into rows. Most tests are
  // about what is inside them, so each row is opened as it appears, as a user would; the test that checks the
  // rows themselves sets window.__keepRowsShut first.
  await page.addInitScript(() => {
    const open = () => {
      if ((window as unknown as { __keepRowsShut?: boolean }).__keepRowsShut) return;
      for (const row of document.querySelectorAll<HTMLElement>("[data-details-toggle] button"))
        if (!row.dataset.autoOpened) {
          row.dataset.autoOpened = "1";
          row.click();
        }
    };
    new MutationObserver(open).observe(document, { childList: true, subtree: true });
  });
  // The one-time welcome card is its own test; elsewhere it's already been seen.
  await page.addInitScript(() => {
    try {
      localStorage.setItem("deckyhub-welcome", "seen");
    } catch {}
  });
  // Every release lookup hits GET /repos/{repo}/releases, which returns a list.
  await page.route("https://api.github.com/**", (route) => route.fulfill({ json: [release] }));
  // No release index unless a test serves one, so release lookups use the API stubs.
  await page.route(RELEASE_INDEX_URL, (route) => route.fulfill({ status: 404, body: "404: Not Found" }));
  await page.route(PLUGIN_STATS_URL, (route) => route.fulfill({ status: 404, body: "404: Not Found" }));
  await page.route("https://raw.githubusercontent.com/**/registry/icons.json", (route) => route.fulfill({ json: [] }));
  await page.route(VIRUS_SCANS_URL, (route) => route.fulfill({ status: 404, body: "404: Not Found" }));
  await page.route(METADEFENDER_URL, (route) => route.fulfill({ status: 404, body: "404: Not Found" }));
  // Search keeps only repos with a Decky plugin.json; every stubbed result has one.
  await page.route("https://raw.githubusercontent.com/**/plugin.json", (route) =>
    route.fulfill({ json: { name: "Test plugin" } }),
  );
  await page.goto("/?bridge=http://127.0.0.1:8643");
});

test("registry icons default on, respect opt-out and keep initials until a square image loads", async ({ page }) => {
  const app = mock(page);
  const settings = (await bridgeCall(page, "get_settings")).result;
  const registry = "https://raw.githubusercontent.com/mazillka/deckyhub-registry/refs/heads/main/registry/";
  const catalog = registry + "icons.json";
  const icon = registry + "icons/eugeniosegala/mako.png";
  let reads = 0;
  await page.route(catalog, (route) => {
    reads++;
    return route.fulfill({ json: ["eugeniosegala/mako"] });
  });
  const discover = async () => {
    await page.goto("/?preview=/deckyhub/discover&bridge=http://127.0.0.1:8643");
    await browseAll(page, "MAKO");
  };
  const card = app.getByRole("heading", { name: "MAKO Decky" }).locator("..");
  const initials = card.getByText("MD", { exact: true });
  const image = card.locator('img[src="' + icon + '"]');
  const classic = { ...settings, uiStyle: "default", registryChannel: "stable" };
  try {
    await bridgeCall(page, "save_settings", { ...classic, showPluginIcons: false });
    await discover();
    await expect(initials).toBeVisible();
    expect(reads).toBe(0);
    await bridgeCall(page, "save_settings", { ...classic, showPluginIcons: undefined });
    expect((await bridgeCall(page, "get_settings")).result.showPluginIcons).toBe(true);
    for (const width of [32, 80, 0]) {
      await page.route(icon, (route) =>
        width
          ? route.fulfill({
              contentType: "image/svg+xml",
              body: '<svg xmlns="http://www.w3.org/2000/svg" width="' + width + '" height="32"/>',
            })
          : route.fulfill({ status: 404 }),
      );
      const request = page.waitForRequest(icon);
      await discover();
      expect((await request).headers().referer).toBeUndefined();
      if (width === 32) {
        await expect(image).toHaveCSS("opacity", "1");
        await expect(initials).toHaveCount(0);
      } else {
        await expect(image).toHaveCount(0);
        await expect(initials).toBeVisible();
      }
      await page.unroute(icon);
    }
    expect(reads).toBe(3); // One registry list per fresh page, shared by all its cards.
  } finally {
    await bridgeCall(page, "save_settings", settings);
  }
});

test("Quick Access navigation opens Discover", async ({ page }) => {
  const app = mock(page);
  const [discover, settings] = await Promise.all([
    app.getByRole("button", { name: "Discover", exact: true }).boundingBox(),
    app.getByRole("button", { name: "Settings", exact: true }).boundingBox(),
  ]);
  expect(settings!.y - (discover!.y + discover!.height)).toBeGreaterThanOrEqual(6);
  // The button counts every plugin Discover lists. On a fresh bridge (CI) the official
  // list is still downloading when this first test starts, so wait for it.
  await expect
    .poll(async () => (await bridgeCall(page, "get_apps")).result.apps.length, { timeout: 30_000 })
    .toBeGreaterThan(0);
  const listed = (await bridgeCall(page, "get_apps")).result.apps.length;
  await expect(
    app.getByRole("button", { name: "Discover", exact: true }).locator(".deckyhub-discover-count"),
  ).toHaveText(String(listed));
  await app.getByRole("button", { name: "Discover", exact: true }).click();

  await expect(app.getByRole("heading", { name: "Discover", exact: true })).toBeVisible();
  await expect(app.getByText("STEAM", { exact: true })).toBeVisible();
  // It opens on its shelves, each a row of cards.
  await expect(app.getByRole("heading", { name: "Most popular", exact: true })).toBeVisible();
  await expect(app.locator(".deckyhub-shelf-popular").getByRole("heading", { level: 3 })).not.toHaveCount(0);
});

test("Quick Access keeps its controller footer below its content", async ({ page }) => {
  const app = mock(page);
  const content = app.locator(".qam-content");
  // Steam's footer spans the screen under the panel, as on the Deck.
  const footer = app.locator(".game-backdrop > .steam-bottombar");
  const [contentBox, footerBox] = await Promise.all([content.boundingBox(), footer.boundingBox()]);
  expect(contentBox).not.toBeNull();
  expect(footerBox).not.toBeNull();
  expect(footerBox!.y).toBeGreaterThanOrEqual(contentBox!.y + contentBox!.height);
});

test("download modal actions use the full modal width", async ({ page }) => {
  const app = mock(page);
  const expectFullWidth = async (name: string) => {
    const [button, modal] = await Promise.all([
      app.getByRole("button", { name, exact: true }).boundingBox(),
      app.locator(".steam-modal").boundingBox(),
    ]);
    expect(button).not.toBeNull();
    expect(modal).not.toBeNull();
    // The modal is zoomed 1.5x like Gaming Mode: 24px padding a side shows as 36.
    expect(button!.width).toBeGreaterThanOrEqual(modal!.width - 72);
  };

  await app.getByRole("button", { name: "Download progress modal", exact: true }).click();
  await expectFullWidth("Cancel");
  await app.getByRole("button", { name: "Cancel", exact: true }).click();
  await app.getByRole("button", { name: "Download complete modal", exact: true }).click();
  await expectFullWidth("OK");
});

test("Discover's Filters open its four menus in one row below Search", async ({ page }) => {
  await page.goto("/?preview=/deckyhub/discover&bridge=http://127.0.0.1:8643");
  await browseAll(page);
  const app = mock(page);
  const boxes = await Promise.all(
    ["Search", "Status", "Category", "Sort", "Then by"].map((label) =>
      app.getByLabel(label, { exact: true }).boundingBox(),
    ),
  );
  const [search, ...menus] = boxes.map((box) => box!);
  // Each menu sits below Search, side by side, wide enough for "All (330)" (cut off on a Deck before).
  for (const menu of menus) {
    expect(menu.y).toBeGreaterThan(search.y + search.height - 1);
    expect(Math.abs(menu.y - menus[0].y)).toBeLessThan(4);
    expect(menu.width).toBeGreaterThan(180);
  }
  expect(search.width).toBeGreaterThan(menus[0].width * 3);
});

test("Discover keeps its refresh action beside the description", async ({ page }) => {
  await page.goto("/?preview=/deckyhub/discover&bridge=http://127.0.0.1:8643");
  const app = mock(page);
  const title = app.getByRole("heading", { name: "Discover", exact: true });
  const description = app.getByText("Browse Decky plugins and install them from their authors' GitHub releases.");
  const refresh = app.getByRole("button", { name: "Refresh", exact: true });

  // On the header's row: its middle falls between the title's top and the description's bottom.
  const [titleBox, descriptionBox, refreshBox] = await Promise.all([
    title.boundingBox(),
    description.boundingBox(),
    refresh.boundingBox(),
  ]);
  const refreshMiddle = refreshBox!.y + refreshBox!.height / 2;
  expect(refreshMiddle).toBeGreaterThan(titleBox!.y);
  expect(refreshMiddle).toBeLessThan(descriptionBox!.y + descriptionBox!.height);
  expect(refreshBox!.x).toBeGreaterThan(descriptionBox!.x + descriptionBox!.width);
});

test("Repository search and action share one row", async ({ page }) => {
  await page.goto("/?preview=/deckyhub/search&bridge=http://127.0.0.1:8643");
  const app = mock(page);
  const search = app.getByLabel("Search GitHub");
  const action = app.getByRole("button", { name: "Search", exact: true });
  await expect(search).toBeVisible();
  await expect(action).toBeVisible();
  await expect(app.getByRole("button", { name: "Clear", exact: true })).toHaveCount(0);
  const measure = async () => {
    const [searchBox, actionBox] = await Promise.all([search.boundingBox(), action.boundingBox()]);
    expect(searchBox).not.toBeNull();
    expect(actionBox).not.toBeNull();
    return { searchBox: searchBox!, actionBox: actionBox! };
  };
  // One centre line for the field and the button (seen off by a few px on a Deck).
  const middle = (box: { y: number; height: number }) => box.y + box.height / 2;
  // The page animates in, so the first reading can be a few px off: poll until the layout settles.
  await expect
    .poll(async () => {
      const { searchBox, actionBox } = await measure();
      return Math.abs(middle(searchBox) - middle(actionBox));
    })
    .toBeLessThan(2);
  const { searchBox, actionBox } = await measure();
  expect(actionBox.x).toBeGreaterThan(searchBox.x);
});

for (const uiStyle of ["default", "experimental"]) {
  test(`Search marks the results that are already installed (${uiStyle})`, async ({ page, request }) => {
    const headers = { Origin: "http://127.0.0.1:5183" };
    const settings = async () =>
      (await (await request.post(BRIDGE_URL, { data: { route: "get_settings", args: [] }, headers })).json()).result;
    const setStyle = async (style: string) =>
      request.post(BRIDGE_URL, {
        data: { route: "save_settings", args: [{ ...(await settings()), uiStyle: style }] },
        headers,
      });
    const removePlugin = seedPlugin("e2e-installed-mark", "MAKO - Frame Generation", "1.0.0");
    await setStyle(uiStyle);
    try {
      // Two plugins the registry lists (so no plugin.json lookups): one installed, one not.
      await page.route("https://api.github.com/search/repositories**", (route) =>
        route.fulfill({
          json: {
            items: [
              { full_name: "eugeniosegala/MAKO", description: "installed", stargazers_count: 5 },
              { full_name: "mubaraknumann/unifideck", description: "not installed", stargazers_count: 4 },
            ],
          },
        }),
      );
      await page.goto("/?preview=/deckyhub/search&bridge=http://127.0.0.1:8643");
      const app = mock(page);
      // The style is applied after the settings load, and switching it rebuilds the page: let it settle first.
      if (uiStyle === "experimental") await expect(app.locator(".dh-exp-nav")).toBeVisible({ timeout: 30_000 });
      // Enter searches in both styles (the Experimental style also has a Search tab).
      await app.getByLabel("Search GitHub").fill("decky");
      await app.getByLabel("Search GitHub").press("Enter");
      const row = (name: string) => app.getByRole("heading", { name }).locator("xpath=ancestor::*[.//button][1]");
      await expect(app.getByRole("heading", { name: "eugeniosegala/MAKO" })).toBeVisible({ timeout: 30_000 });
      await expect(row("eugeniosegala/MAKO").getByText("Installed", { exact: true })).toBeVisible();
      await expect(row("mubaraknumann/unifideck").getByText("Installed", { exact: true })).toHaveCount(0);
    } finally {
      await setStyle("default");
      removePlugin();
    }
  });
}

test("Repository search stays enabled but skips blank queries", async ({ page }) => {
  let requests = 0;
  await page.route("https://api.github.com/search/repositories**", (route) => {
    requests++;
    return route.fulfill({ json: { items: [] } });
  });
  await page.goto("/?preview=/deckyhub/search&bridge=http://127.0.0.1:8643");
  const search = mock(page).getByRole("button", { name: "Search", exact: true });

  await expect(search).toBeEnabled();
  await search.click();
  expect(requests).toBe(0);
});

test("Repository import and export share one row", async ({ page }) => {
  await page.goto("/?preview=/deckyhub/repositories&bridge=http://127.0.0.1:8643");
  const app = mock(page);
  const exportButton = app.getByRole("button", { name: "Export", exact: true });
  const importButton = app.getByRole("button", { name: "Import", exact: true });

  const [exportBox, importBox] = await Promise.all([exportButton.boundingBox(), importButton.boundingBox()]);
  expect(Math.abs(exportBox!.y - importBox!.y)).toBeLessThan(20);
  expect(importBox!.x).toBeGreaterThan(exportBox!.x);
});

test("Cleanup shows only when the downloads folder has files, and clearing requires confirmation", async ({ page }) => {
  // dev-server.py points the bridge's download folder at .dev-data/downloads.
  const downloads = new URL("../.dev-data/downloads/", import.meta.url);
  rmSync(downloads, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  const app = mock(page);
  await page.goto("/?bridge=http://127.0.0.1:8643");
  await expect(app.getByRole("button", { name: "Discover", exact: true })).toBeVisible();
  await expect(app.getByText("Cleanup", { exact: true })).toHaveCount(0);

  mkdirSync(downloads, { recursive: true });
  writeFileSync(new URL("old-plugin.zip", downloads), "zip");
  await page.goto("/?bridge=http://127.0.0.1:8643");
  await app.locator(".qam-content").getByRole("button", { name: "Empty Folder", exact: true }).click();

  await expect(app.getByText("Permanently remove all files in ~/Downloads/deckyhub?")).toBeVisible();
  // The two actions stack full-width, each on its own line.
  const modal = app.locator(".steam-modal");
  const [confirm, cancel] = await Promise.all([
    modal.getByRole("button", { name: "Empty Folder", exact: true }).boundingBox(),
    modal.getByRole("button", { name: "Cancel", exact: true }).boundingBox(),
  ]);
  expect(cancel!.y).toBeGreaterThanOrEqual(confirm!.y + confirm!.height);
  expect(Math.abs(cancel!.width - confirm!.width)).toBeLessThan(2);
  await expect(modal.getByText("old-plugin.zip")).toBeVisible();

  // Emptying it removes the file and the section with it.
  await modal.getByRole("button", { name: "Empty Folder", exact: true }).click();
  await expect(app.locator(".qam-content").getByRole("button", { name: "Empty Folder", exact: true })).toHaveCount(0);
  await expect(app.getByText("Cleanup", { exact: true })).toHaveCount(0);
});

test("Switching the language loads that language's chunk, and English comes back", async ({ page }) => {
  const app = mock(page);
  const save = (language: string) =>
    bridgeCall(page, "save_settings", {
      overwriteExisting: true,
      updateChannel: "stable",
      language,
      columnsPerRow: 3,
      githubToken: "",
    });
  try {
    await save("uk");
    await app.getByRole("button", { name: "/deckyhub/settings" }).click();
    await expect(app.getByText("Мова", { exact: true }).first()).toBeVisible();
    await save("en");
    await app.getByRole("button", { name: "/deckyhub/discover" }).click();
    await app.getByRole("button", { name: "/deckyhub/settings" }).click();
    await expect(app.getByText("Language", { exact: true }).first()).toBeVisible();
  } finally {
    await save("auto");
  }
});

test("Export Logs zips the backend log into Downloads", async ({ page }) => {
  // dev-server.py logs to .dev-data/logs/ and points Downloads at .dev-data/home/Downloads.
  const downloads = new URL("../.dev-data/home/Downloads/", import.meta.url);
  rmSync(downloads, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  const app = mock(page);
  const toast = page.waitForEvent("console", (message) => message.text().includes("Exported to"));
  await app.getByRole("button", { name: "/deckyhub/settings" }).click();
  await settingsTab(page, "Logs");
  await app.getByRole("button", { name: "Export Logs", exact: true }).click();

  const name = (await toast).text().match(/DeckyHub-logs-\d{8}-\d{6}\.zip/)?.[0];
  expect(name).toBeTruthy();
  expect(readFileSync(new URL(name!, downloads)).subarray(0, 2).toString()).toBe("PK");
  // Backend actions land in the log the zip is built from.
  expect(readFileSync(new URL("../.dev-data/logs/deckyhub.log", import.meta.url), "utf8")).toContain("Listed");
  rmSync(downloads, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

test("Sign in with GitHub shows a code and saves the token GitHub hands over", async ({ page }) => {
  const app = mock(page);
  try {
    await app.getByRole("button", { name: "/deckyhub/settings" }).click();
    await settingsTab(page, "GitHub");
    // Cancelling forgets the sign-in.
    await app.getByRole("button", { name: "Sign in with GitHub", exact: true }).click();
    await expect(app.getByText("MOCK-1234", { exact: true })).toBeVisible();
    await expect(app.getByText(/^Expires in \d+:\d\d$/)).toBeVisible();
    await app.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(app.getByRole("button", { name: "Sign in with GitHub", exact: true })).toBeVisible();
    expect((await bridgeCall(page, "poll_github_sign_in")).result).toEqual({ status: "none" });

    // Approving on github.com (the mock approves the first poll) saves the token.
    await app.getByRole("button", { name: "Sign in with GitHub", exact: true }).click();
    await expect(app.getByText("MOCK-1234", { exact: true })).toBeVisible();
    await expect
      .poll(async () => (await bridgeCall(page, "get_settings")).result.githubToken, { timeout: 20_000 })
      .toBe("gho_" + "m".repeat(36));
    await expect(app.getByRole("button", { name: "Sign in with GitHub", exact: true })).toBeVisible();
  } finally {
    const current = (await bridgeCall(page, "get_settings")).result;
    await bridgeCall(page, "save_settings", { ...current, githubToken: "" });
  }
});

test("Plugin packs: importing one adds unknown repositories and installs nothing", async ({ page }) => {
  const downloads = new URL("../.dev-data/home/Downloads/", import.meta.url);
  mkdirSync(downloads, { recursive: true });
  const file = new URL("e2e-pack.json", downloads);
  writeFileSync(
    file,
    JSON.stringify({
      schemaVersion: 1,
      name: "E2E pack",
      plugins: [{ repo: "eugeniosegala/MAKO" }, { repo: "e2e-owner/e2e-pack-plugin" }, { repo: "../../etc" }],
    }),
  );
  const before = (await bridgeCall(page, "get_settings")).result.customRepos;
  try {
    const result = (await bridgeCall(page, "import_plugin_pack", fileURLToPath(file))).result;
    expect(result).toMatchObject({ name: "E2E pack", count: 2, added: ["e2e-owner/e2e-pack-plugin"], manual: [] });
    expect((await bridgeCall(page, "get_settings")).result.customRepos).toContain("e2e-owner/e2e-pack-plugin");
    // Nothing is installed by an import.
    expect(
      (await bridgeCall(page, "get_apps")).result.apps.find(
        (app: { repo: string }) => app.repo === "e2e-owner/e2e-pack-plugin",
      ).installedVersion,
    ).toBeNull();
    // A file outside the home folder is refused.
    expect((await bridgeCall(page, "import_plugin_pack", "/etc/hostname")).error).toBeTruthy();
  } finally {
    await bridgeCall(page, "remove_custom_repo", "e2e-owner/e2e-pack-plugin");
    expect((await bridgeCall(page, "get_settings")).result.customRepos).toEqual(before);
    rmSync(file, { force: true });
  }
});

test("Plugin packs: restoring installs the saved version only after the user's tap", async ({ page }) => {
  const downloads = new URL("../.dev-data/home/Downloads/", import.meta.url);
  mkdirSync(downloads, { recursive: true });
  const file = new URL("e2e-restore.json", downloads);
  writeFileSync(
    file,
    JSON.stringify({
      schemaVersion: 1,
      name: "E2E setup",
      plugins: [{ repo: "eugeniosegala/MAKO", version: "1.2.0", disabled: true }],
      manual: [{ name: "Sideloaded Thing", version: "0.3" }],
    }),
  );
  const sha = "c".repeat(64);
  await page.route(RELEASE_INDEX_URL, (route) => route.fulfill({ status: 404 }));
  await mockMakoReleases(page, [makoRelease("plugin-v1.2.3", sha, "02"), makoRelease("plugin-v1.2.0", sha)]);
  await recordInstalls(page);
  page.on("dialog", (dialog) => void dialog.accept(fileURLToPath(file)));

  try {
    await page.goto("/?preview=/deckyhub/repositories&bridge=http://127.0.0.1:8643");
    const app = mock(page);
    await app.getByRole("button", { name: "Import a pack", exact: true }).click();
    const modal = app.locator(".steam-modal");
    const row = modal.locator('[data-restore-row="eugeniosegala/MAKO"]');
    await expect(row).toContainText("In the pack: v1.2.0");
    await expect(row).toContainText("Not installed");
    await expect(row).toContainText("It was switched off");
    await expect(modal).toContainText("Sideloaded Thing v0.3");
    // What is missing starts selected, in the pack's version.
    const include = row.getByRole("checkbox");
    await expect(include).toBeChecked();
    const install = modal.getByRole("button", { name: "Install selected", exact: true });
    await include.uncheck();
    await expect(install).toBeDisabled();
    await include.check();

    const calls = () =>
      pluginFrame(page).evaluate(() => (window as unknown as { __installCalls: unknown[][] }).__installCalls);
    expect(await calls()).toHaveLength(0);
    await install.click();
    await expect.poll(calls).toHaveLength(1);
    const [[route, requests]] = (await calls()) as [string, { version: string; install_type: number }[]][];
    expect(route).toBe("utilities/install_plugins");
    expect(requests.map(({ version, install_type }) => [version, install_type])).toEqual([["1.2.0", 0]]);
  } finally {
    rmSync(file, { force: true });
  }
});

test("Plugin storage: measuring lists each plugin's folder sizes and log time", async ({ page }) => {
  const data = new URL("../.dev-data/", import.meta.url);
  const folders = ["plugins", "data", "logs"].map((area) => new URL(`${area}/e2e-health/`, data));
  const [plugin, files, logs] = folders;
  for (const folder of folders) mkdirSync(folder, { recursive: true });
  writeFileSync(new URL("plugin.json", plugin), JSON.stringify({ name: "E2E Health" }));
  writeFileSync(new URL("blob", files), "x".repeat(3 * 1024 * 1024));
  writeFileSync(new URL("a.log", logs), "line");

  try {
    await page.goto("/?preview=/deckyhub/settings&bridge=http://127.0.0.1:8643");
    const app = mock(page);
    await settingsTab(page, "Logs");
    const row = app.locator('[data-health-row="e2e-health"]');
    // Nothing is measured until asked.
    await expect(row).toHaveCount(0);
    await app.getByRole("button", { name: "Measure", exact: true }).click();
    await expect(row).toContainText("E2E Health");
    await expect(row).toContainText("Data: 3");
    await expect(row).toContainText("Settings: 0 B");
    await expect(row).toContainText("Logs last changed");
  } finally {
    for (const folder of folders) rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("Backups: a plugin's settings are saved before a change and can be restored from Settings", async ({ page }) => {
  const data = new URL("../.dev-data/", import.meta.url);
  const plugin = new URL("plugins/e2e-backup/", data);
  const settings = new URL("settings/e2e-backup/", data);
  mkdirSync(plugin, { recursive: true });
  mkdirSync(settings, { recursive: true });
  writeFileSync(new URL("plugin.json", plugin), JSON.stringify({ name: "E2E Backup Plugin", version: "1.0.0" }));
  writeFileSync(new URL("config.json", settings), '{"volume": 7}');
  const app = mock(page);
  try {
    // What DeckyHub calls before an update or removal.
    expect((await bridgeCall(page, "backup_plugin_settings", "E2E Backup Plugin")).result.file).toMatch(
      /^e2e-backup--\d{8}-\d{6}\.tar\.gz$/,
    );
    writeFileSync(new URL("config.json", settings), '{"volume": 1}');

    await app.getByRole("button", { name: "/deckyhub/settings" }).click();
    await settingsTab(page, "Logs");
    await expect(app.getByText("Backups", { exact: true })).toBeVisible();
    await expect(app.getByText("Back up settings before updates and removal")).toBeVisible();
    await app.getByRole("button", { name: "Restore", exact: true }).first().click();
    await expect(app.getByText("Restore e2e-backup's settings?")).toBeVisible();
    await app.locator(".steam-modal").getByRole("button", { name: "Restore", exact: true }).click();
    await expect.poll(() => readFileSync(new URL("config.json", settings), "utf8")).toBe('{"volume": 7}');

    // The settings it replaced were backed up first, and a backup can be removed.
    const { backups } = (await bridgeCall(page, "list_settings_backups")).result;
    expect(backups.filter((item: { plugin: string }) => item.plugin === "e2e-backup")).toHaveLength(2);
    expect(
      (await bridgeCall(page, "restore_settings_backup", "e2e-backup", "../../x.tar.gz")).result.error,
    ).toBeTruthy();
  } finally {
    rmSync(new URL("settings/backups/", data), {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 100,
    });
    rmSync(plugin, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    rmSync(settings, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("Leftovers: folders of plugins that are gone are found, picked and removed with their settings backed up", async ({
  page,
}) => {
  const data = new URL("../.dev-data/", import.meta.url);
  for (const area of ["settings", "data"]) {
    mkdirSync(new URL(`${area}/ghost-plugin/`, data), { recursive: true });
    writeFileSync(new URL(`${area}/ghost-plugin/file.txt`, data), "x".repeat(2048));
  }
  const app = mock(page);
  try {
    await app.getByRole("button", { name: "/deckyhub/settings" }).click();
    await settingsTab(page, "Logs");
    await app.getByRole("button", { name: "Look for leftovers", exact: true }).click();
    const ghost = app.getByRole("checkbox", { name: /ghost-plugin/ });
    await expect(ghost).toBeVisible();
    // Nothing is picked for the user.
    await expect(app.getByRole("button", { name: /^Remove selected/ })).toHaveCount(0);
    await ghost.click();
    await app.getByRole("button", { name: "Remove selected (1)", exact: true }).click();
    await expect(app.getByText("Remove 1 leftover folders?")).toBeVisible();
    await app.locator(".steam-modal").getByRole("button", { name: "Remove selected (1)", exact: true }).click();
    await expect.poll(() => existsSync(new URL("settings/ghost-plugin/", data))).toBe(false);
    expect(existsSync(new URL("data/ghost-plugin/", data))).toBe(false);
    // The settings were backed up first, so a mistaken pick can be undone.
    const { backups } = (await bridgeCall(page, "list_settings_backups")).result;
    expect(backups.some((item: { plugin: string }) => item.plugin === "ghost-plugin")).toBe(true);
    // An installed plugin's folder, DeckyHub's own and a name that climbs out are refused.
    const refused = (await bridgeCall(page, "remove_leftovers", ["DeckyHub", "../data", ".hidden"])).result;
    expect(refused.removed).toBe(0);
  } finally {
    for (const area of ["settings", "data"])
      rmSync(new URL(`${area}/ghost-plugin/`, data), { recursive: true, force: true });
    rmSync(new URL("settings/backups/", data), { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("DeckyHub automatically notifies about an available update", async ({ page }) => {
  const newerRelease = deckyHubRelease("v9.9.9", { sha: "b" });
  await mockDeckyHubReleases(page, [newerRelease]);
  await page.goto("/?bridge=http://127.0.0.1:8643");
  const app = mock(page);
  await expect(app.getByText("DeckyHub: DeckyHub update v9.9.9 is available.")).toBeVisible();

  // Reopening the panel doesn't toast the same update again; its button names it.
  await page.reload();
  await expect(
    app.locator(".qam-content").getByRole("button", { name: "Update to v9.9.9", exact: true }),
  ).toBeVisible();
  await expect(app.getByText("DeckyHub: DeckyHub update v9.9.9 is available.")).toHaveCount(0);
  await app.locator(".qam-content").getByRole("button", { name: "DeckyHub Update", exact: true }).click();
  await expect(
    app.locator(".steam-modal").getByRole("button", { name: "Update to v9.9.9", exact: true }),
  ).toBeVisible();
  await expect(app.getByRole("button", { name: "Release Page", exact: true })).toBeVisible();
});

test("DeckyHub's own update check asks GitHub, not a lagging release index", async ({ page }) => {
  // The index hasn't caught up with the newest DeckyHub release yet.
  await page.route(RELEASE_INDEX_URL, (route) =>
    route.fulfill({
      json: {
        generatedAt: new Date().toISOString(),
        releases: { "mazillka/deckyhub-plugin": [deckyHubRelease("v9.9.8", { sha: "c" })] },
      },
    }),
  );
  await mockDeckyHubReleases(page, [deckyHubRelease("v9.9.9", { sha: "b" }), deckyHubRelease("v9.9.8", { sha: "c" })]);
  await page.goto("/?bridge=http://127.0.0.1:8643");
  await expect(
    mock(page).locator(".qam-content").getByRole("button", { name: "Update to v9.9.9", exact: true }),
  ).toBeVisible();
});

test("DeckyHub's update check falls back to the release index when GitHub refuses", async ({ page }) => {
  await page.route(RELEASE_INDEX_URL, (route) =>
    route.fulfill({
      json: {
        generatedAt: new Date().toISOString(),
        releases: { "mazillka/deckyhub-plugin": [deckyHubRelease("v9.9.8", { sha: "c" })] },
      },
    }),
  );
  await page.route("https://api.github.com/repos/mazillka/deckyhub-plugin/releases?per_page=20", (route) =>
    route.fulfill({ status: 403, json: { message: "API rate limit exceeded" } }),
  );
  await page.goto("/?bridge=http://127.0.0.1:8643");
  await expect(
    mock(page).locator(".qam-content").getByRole("button", { name: "Update to v9.9.8", exact: true }),
  ).toBeVisible();
});

test("DeckyHub's panel Update hands the newer release straight to Decky's installer", async ({ page }) => {
  await mockDeckyHubReleases(page, [deckyHubRelease("v9.9.9", { sha: "b" })]);
  await recordInstalls(page);
  await page.goto("/?bridge=http://127.0.0.1:8643");
  const app = mock(page);
  await app.locator(".qam-content").getByRole("button", { name: "Update to v9.9.9", exact: true }).click();

  // No update window in between: Decky's own dialog takes over.
  await expect(app.locator(".steam-modal")).toHaveCount(0);
  const frame = page.frames().find((candidate) => candidate !== page.mainFrame())!;
  await expect
    .poll(() => frame.evaluate(() => (window as unknown as { __installCalls: unknown[][] }).__installCalls))
    .toEqual([
      ["utilities/install_plugin", localZip(deckyHubZipUrl("v9.9.9")), "DeckyHub", "9.9.9", "b".repeat(64), 2],
    ]);
});

test("Y and X on DeckyHub's panel Update show the release notes and download the ZIP", async ({ page }) => {
  await mockDeckyHubReleases(page, [{ ...deckyHubRelease("v9.9.9", { sha: "b" }), body: "Snappier menus." }]);
  await recordInstalls(page);
  await page.goto("/?bridge=http://127.0.0.1:8643");
  const app = mock(page);
  const update = app.locator(".qam-content").getByRole("button", { name: "Update to v9.9.9", exact: true });
  await update.focus();
  await expect(app.locator(".steam-legend")).toContainText("Ⓨ Release Info");
  await expect(app.locator(".steam-legend")).toContainText("Ⓧ Download ZIP");

  await update.press("y");
  await expect(app.locator(".steam-modal", { hasText: "DeckyHub v9.9.9" }).getByText("Snappier menus.")).toBeVisible();
  await page.reload();
  await app.locator(".qam-content").getByRole("button", { name: "Update to v9.9.9", exact: true }).press("x");
  await expect(app.locator(".steam-modal", { hasText: "DeckyHub-v9.9.9.zip" })).toBeVisible();
  // Neither key installs anything.
  const frame = page.frames().find((candidate) => candidate !== page.mainFrame())!;
  expect(await frame.evaluate(() => (window as unknown as { __installCalls: unknown[][] }).__installCalls)).toEqual([]);
});

test("DeckyHub doesn't advertise an older release as an available update", async ({ page }) => {
  // The installed version is a pre-release (package.json); the stable
  // channel's newest release is older, so it must not show as "available".
  const olderStable = deckyHubRelease("v0.9.0", { sha: "c" });
  await mockDeckyHubReleases(page, [olderStable]);
  await page.goto("/?bridge=http://127.0.0.1:8643");
  const app = mock(page);

  await expect(app.locator(".qam-content").getByRole("button", { name: "DeckyHub Update", exact: true })).toBeVisible();
  await expect(app.locator(".qam-content").getByRole("button", { name: /^Update to v/ })).toHaveCount(0);
  await expect(app.getByText(/DeckyHub update v0\.9\.0 is available/)).toHaveCount(0);
  await app.locator(".qam-content").getByRole("button", { name: "DeckyHub Update", exact: true }).click();
  await expect(app.getByRole("button", { name: "Downgrade to v0.9.0", exact: true })).toBeVisible();
});

test("DeckyHub's Check for Updates snaps the version picker back to the channel's latest", async ({ page }) => {
  const installedRelease = deckyHubRelease(deckyHubTag);
  const olderRelease = deckyHubRelease("v0.9.0", { sha: "c" });
  await mockDeckyHubReleases(page, [installedRelease, olderRelease]);
  await page.goto("/?bridge=http://127.0.0.1:8643");
  const app = mock(page);
  await app.locator(".qam-content").getByRole("button", { name: "DeckyHub Update", exact: true }).click();

  // Pick the older release to inspect a downgrade...
  await app.getByLabel("Version").selectOption({ label: "v0.9.0" });
  await expect(app.getByLabel("Version")).toHaveValue("v0.9.0");

  // ...then explicitly check for updates: the selection should jump back to
  // the channel's newest release (here, the installed one), not stay parked
  // on whatever was selected before.
  await app.locator(".steam-modal").getByRole("button", { name: "Check for Updates", exact: true }).click();

  await expect(app.getByLabel("Version")).toHaveValue(deckyHubTag);
  await expect(app.getByRole("button", { name: `Reinstall v${deckyHubVersion}`, exact: true })).toBeVisible();
});

test("DeckyHub distinguishes rc versions sharing the same release number", async ({ page }) => {
  // Regression test: versionNumbers()'s regex used to strip the "-rc.N"
  // suffix entirely, so "1.0.3-rc.1"/"-rc.2"/"-rc.3" all parsed as the same
  // "1.0.3" and switching between them in the version picker always showed
  // "Reinstall" — never "Update" or "Downgrade" — no matter which was picked.
  const installedRelease = deckyHubRelease(deckyHubTag);
  const olderRcRelease = deckyHubRelease(olderRcTag);
  const newerRcRelease = deckyHubRelease(newerRcTag);
  await mockDeckyHubReleases(page, [newerRcRelease, installedRelease, olderRcRelease]);
  await page.goto("/?bridge=http://127.0.0.1:8643");
  const app = mock(page);
  await app.locator(".qam-content").getByRole("button", { name: "DeckyHub Update", exact: true }).click();

  // The modal defaults to the channel's newest release (newerRcRelease is
  // versions[0] in the mocked list), not the installed one, so it shows
  // "Update to …" immediately rather than "Reinstall …".
  await expect(
    app.locator(".steam-modal").getByRole("button", { name: `Update to ${newerRcTag}`, exact: true }),
  ).toBeVisible();

  await app.getByLabel("Version").selectOption({ label: olderRcTag });
  await expect(app.getByRole("button", { name: `Downgrade to ${olderRcTag}`, exact: true })).toBeVisible();

  await app.getByLabel("Version").selectOption({ label: `${deckyHubTag} (installed)` });
  await expect(app.getByRole("button", { name: `Reinstall v${deckyHubVersion}`, exact: true })).toBeVisible();
});

test("DeckyHub picks the newest release by publish date even when GitHub returns the list out of order", async ({
  page,
}) => {
  // Regression test: GitHub's list-releases endpoint has been observed
  // returning a just-published release sandwiched in the middle of the
  // array instead of first, so trusting array order for "latest" silently
  // pointed the version picker (and its "(latest)" tag) at a stale release.
  // The mock below deliberately places the truly-newest release (by
  // published_at) in the middle of the response to reproduce that.
  const installedRelease = deckyHubRelease(deckyHubTag, { publishedAt: "2026-01-01T00:00:00Z" });
  const olderRcRelease = deckyHubRelease(olderRcTag, { publishedAt: "2026-01-02T00:00:00Z" });
  const newerRcRelease = deckyHubRelease(newerRcTag, { publishedAt: "2026-01-03T00:00:00Z" });
  // Out-of-order on purpose: the newest release (by published_at) isn't array[0].
  await mockDeckyHubReleases(page, [installedRelease, newerRcRelease, olderRcRelease]);
  await page.goto("/?bridge=http://127.0.0.1:8643");
  const app = mock(page);
  await app.locator(".qam-content").getByRole("button", { name: "DeckyHub Update", exact: true }).click();

  await expect(
    app.locator(".steam-modal").getByRole("button", { name: `Update to ${newerRcTag}`, exact: true }),
  ).toBeVisible();
  await expect(app.locator(".steam-modal").getByLabel("Version")).toHaveValue(newerRcRelease.tag_name);
  const options = await app.locator(".steam-modal").getByLabel("Version").locator("option").allTextContents();
  expect(options.find((label) => label.includes("(latest)"))).toBe(`${newerRcTag} (latest)`);
});

test("DeckyHub falls back to a clear message when automatic update can't reach Decky Loader", async ({ page }) => {
  await mockDeckyHubReleases(page, [deckyHubRelease(deckyHubTag)]);
  await page.goto("/?bridge=http://127.0.0.1:8643");
  const app = mock(page);
  await app.locator(".qam-content").getByRole("button", { name: "DeckyHub Update", exact: true }).click();

  // The dev mock never defines window.DeckyBackend, mirroring a Decky Loader
  // build old enough not to expose it — the same fallback path real users hit.
  await app.getByRole("button", { name: `Reinstall v${deckyHubVersion}`, exact: true }).click();

  await expect(app.getByText("Automatic update is unavailable right now — use Download ZIP instead.")).toBeVisible();
  await expect(app.getByRole("button", { name: "Download ZIP", exact: true })).toBeVisible();
});

test("DeckyHub's Reinstall closes its window and hands the release to Decky's installer", async ({ page }) => {
  await mockDeckyHubReleases(page, [deckyHubRelease(deckyHubTag)]);
  await recordInstalls(page);
  await page.goto("/?bridge=http://127.0.0.1:8643");
  const app = mock(page);
  await app.locator(".qam-content").getByRole("button", { name: "DeckyHub Update", exact: true }).click();
  await app.getByRole("button", { name: `Reinstall v${deckyHubVersion}`, exact: true }).click();

  // Decky's own confirm/progress dialog takes over, so this window gets out of the way.
  await expect(app.locator(".steam-modal")).toHaveCount(0);
  const frame = page.frames().find((candidate) => candidate !== page.mainFrame())!;
  await expect
    .poll(() => frame.evaluate(() => (window as unknown as { __installCalls: unknown[][] }).__installCalls))
    .toEqual([
      [
        "utilities/install_plugin",
        localZip(deckyHubZipUrl(deckyHubTag)),
        "DeckyHub",
        deckyHubVersion,
        "a".repeat(64),
        1,
      ],
    ]);
});

test("DeckyHub version picker re-filters by channel and leaves the channel as it found it", async ({ page }) => {
  const stableRelease = deckyHubRelease(deckyHubTag, { publishedAt: "2026-01-01T00:00:00Z" });
  const prereleaseRelease = deckyHubRelease("v999.0.0-beta", {
    sha: "d",
    prerelease: true,
    publishedAt: "2026-01-02T00:00:00Z",
  });
  await mockDeckyHubReleases(page, [stableRelease, prereleaseRelease]);
  await page.goto("/?bridge=http://127.0.0.1:8643");
  const app = mock(page);
  await app.locator(".qam-content").getByRole("button", { name: "DeckyHub Update", exact: true }).click();
  await expect(app.getByLabel("Version")).toHaveValue(deckyHubTag);

  await app.getByLabel("Update Channel").selectOption({ label: "Pre-releases" });

  await expect(app.getByLabel("Version")).toHaveValue("v999.0.0-beta");
  await expect(
    app.locator(".steam-modal").getByRole("button", { name: "Update to v999.0.0-beta", exact: true }),
  ).toBeVisible();
  // Pre-releases lists stable releases too, so a newer stable is never hidden.
  await expect(app.getByLabel("Version").locator(`option[value="${deckyHubTag}"]`)).toHaveCount(1);

  // changeChannel() persists to the real (shared) settings.json via the dev
  // bridge, fire-and-forget from the UI's perspective — clicking the dropdown
  // back to "Stable" wouldn't reliably outlast the test (Playwright tears the
  // page down as soon as this function returns, racing the unawaited save).
  // Round-trip the bridge directly and await it so the reset actually lands
  // before this test — and the suite — finishes.
  const { result: settings } = await bridgeCall(page, "get_settings");
  await bridgeCall(page, "save_settings", { ...settings, updateChannel: "stable" });
});

test("DeckyHub update modal's Close button spans its column and dismisses the modal", async ({ page }) => {
  await page.goto("/?bridge=http://127.0.0.1:8643");
  const app = mock(page);
  await app.locator(".qam-content").getByRole("button", { name: "DeckyHub Update", exact: true }).click();

  // As wide as Download ZIP above it, the whole actions column.
  const [closeBox, zipBox] = await Promise.all([
    app.getByRole("button", { name: "Close", exact: true }).boundingBox(),
    app.locator(".steam-modal").getByRole("button", { name: "Download ZIP", exact: true }).boundingBox(),
  ]);
  expect(Math.abs(closeBox!.width - zipBox!.width)).toBeLessThan(2);

  await app.getByRole("button", { name: "Close", exact: true }).click();
  await expect(app.getByText("DeckyHub Update", { exact: true })).toBeHidden();
});

test("Search shows every result, with no pages", async ({ page }) => {
  await page.route("https://api.github.com/search/repositories**", (route) =>
    route.fulfill({
      json: {
        items: Array.from({ length: 12 }, (_, index) => ({
          full_name: `example/repo-${index}`,
          description: "Test repository",
          stargazers_count: index,
        })),
      },
    }),
  );
  await page.goto("/?preview=/deckyhub/search&bridge=http://127.0.0.1:8643");
  const app = mock(page);
  await app.getByLabel("Search GitHub").fill("example");
  await app.getByRole("button", { name: "Search", exact: true }).click();
  await expect(app.getByRole("heading", { name: "example/repo-11" })).toBeVisible();
  await expect(app.getByRole("button", { name: "Next", exact: true })).toHaveCount(0);
});

test("Search hints what to type, and Enter searches", async ({ page }) => {
  await page.route("https://api.github.com/search/repositories**", (route) =>
    route.fulfill({
      json: { items: [{ full_name: "example/enter-repo", description: "Test repository", stargazers_count: 1 }] },
    }),
  );
  await page.goto("/?preview=/deckyhub/search&bridge=http://127.0.0.1:8643");
  const field = mock(page).getByLabel("Search GitHub");
  await expect(field).toHaveAttribute("placeholder", "Plugin name, author or feature");
  await field.fill("example");
  await field.press("Enter");
  await expect(mock(page).getByRole("heading", { name: "example/enter-repo" })).toBeVisible();
});

test("Discover's search also matches app descriptions", async ({ page }) => {
  await page.goto("/?preview=/deckyhub/discover&bridge=http://127.0.0.1:8643");
  await browseAll(page);
  const app = mock(page);
  await app.getByLabel("Search").fill("lossless scaling");

  await expect(app.getByRole("heading", { name: "MAKO Decky" })).toBeVisible();
  await expect(app.getByRole("heading", { name: "Unifideck" })).toHaveCount(0);
});

test("Discover reports an empty filtered result", async ({ page }) => {
  const app = mock(page);
  await app.getByRole("button", { name: "/deckyhub/discover" }).click();
  await browseAll(page);
  await app.getByLabel("Search").fill("does-not-exist");

  await expect(app.getByRole("heading", { name: "No repositories are available." })).toBeVisible();
  // Clear resets the filters straight from the empty state.
  await app.locator(".deckyhub-empty").getByRole("button", { name: "Clear", exact: true }).click();
  await expect(app.getByLabel("Search")).toHaveValue("");
  await expect(app.getByRole("heading", { name: "No repositories are available." })).toHaveCount(0);
});

test("Discover filters by category", async ({ page }) => {
  const app = mock(page);
  await app.getByRole("button", { name: "/deckyhub/discover" }).click();
  await browseAll(page, "MAKO");
  await app.getByLabel("Category").selectOption("Mod Managers");

  await expect(app.getByRole("heading", { name: "MAKO Decky" })).toHaveCount(0);
  await app.getByLabel("Category").selectOption("");
  await expect(app.getByRole("heading", { name: "MAKO Decky" })).toBeVisible();
});

test("Discover sorts A to Z, Z to A and by most recently added", async ({ page }) => {
  const app = mock(page);
  await app.getByRole("button", { name: "/deckyhub/discover" }).click();
  await browseAll(page);
  const names = () => app.locator("[data-flow-children] h3").allTextContents();
  const sorted = (list: string[]) => [...list].sort((a, b) => a.localeCompare(b));

  await expect
    .poll(async () => {
      const list = await names();
      return list.length > 1 && list.join() === sorted(list).join();
    })
    .toBe(true);
  await app.getByLabel("Sort").selectOption("za");
  await expect
    .poll(async () => {
      const list = await names();
      return list.join() === sorted(list).reverse().join();
    })
    .toBe(true);
  // Recently added: the registry only appends, so its last entry comes first.
  await app.getByLabel("Sort").selectOption("added");
  const last = (await bridgeCall(page, "get_apps")).result.apps.at(-1).name;
  await expect.poll(async () => (await names())[0]).toBe(last);
});

test("Discover shows each plugin's stats, sorts by them and counts every filter option", async ({ page }) => {
  await page.route(PLUGIN_STATS_URL, (route) =>
    route.fulfill({
      json: {
        generatedAt: new Date().toISOString(),
        plugins: {
          "eugeniosegala/mako": { downloads: 73981, stars: 680, updated: new Date().toISOString(), root: false },
          "mubaraknumann/unifideck": { downloads: 110541, stars: 1410, updated: "2024-01-01T00:00:00Z", root: true },
        },
      },
    }),
  );
  const app = mock(page);
  await app.getByRole("button", { name: "/deckyhub/discover" }).click();
  await browseAll(page);
  // Cards show every stat (a list row leaves out Updated).
  await app.getByRole("button", { name: "Grid", exact: true }).click();
  // The two plugins with stats lead when sorting by them, so both are on page 1.
  await app.getByLabel("Sort").selectOption("downloads");
  const mako = app.getByRole("heading", { name: "MAKO Decky" }).locator("..");
  const unifideck = app.getByRole("heading", { name: "Unifideck" }).locator("..");
  await expect(mako.getByText("↓ 74K")).toBeVisible();
  await expect(mako.getByText("★ 680")).toBeVisible();
  await expect(mako.getByText("Runs as root")).toHaveCount(0);
  await expect(mako.getByText("Updated today")).toBeVisible();
  await expect(unifideck.getByText(/^Updated /)).toHaveCount(0);
  await expect(unifideck.getByText("Runs as root")).toBeVisible();
  await expect(unifideck.getByText("No release in a year")).toBeVisible();
  // The badge's tooltip doesn't show on a Deck, so Discover explains it in words.
  // The badges get their own one-line notice beside the disclaimer; More says what Runs as root means.
  await expect(app.locator(".deckyhub-root-legend")).toHaveCount(0);
  await app.locator(".deckyhub-badge-notice").getByRole("button", { name: "More", exact: true }).click();
  await expect(app.locator(".deckyhub-root-legend")).toHaveText(/Runs as root.*full access to the system/);
  await expect(app.locator(".deckyhub-total-downloads")).toHaveText("184.5K downloads");

  const order = async () => {
    const names = await app.getByRole("heading").allTextContents();
    return names.indexOf("Unifideck") - names.indexOf("MAKO Decky");
  };
  await app.getByLabel("Sort").selectOption("downloads");
  await expect.poll(order).toBeLessThan(0);
  await expect(app.getByLabel("Sort").locator("option")).toHaveText([
    "A to Z",
    "Z to A",
    "Most downloaded",
    "Rising this week",
    "Most stars",
    "Recently updated",
    "Recently added",
  ]);

  // Every option says how many cards it would show next to the other filters.
  const total = (await bridgeCall(page, "get_apps")).result.apps.length;
  await expect(app.getByLabel("Status").locator("option").first()).toHaveText(`All (${total})`);
  await expect(app.getByLabel("Category").locator("option", { hasText: "Frame Generation" })).toHaveText(
    /^Frame Generation \(\d+\)$/,
  );
});

test("Discover's Then by breaks Sort's ties, and A to Z breaks the rest", async ({ page }) => {
  await page.route(PLUGIN_STATS_URL, (route) =>
    route.fulfill({
      json: {
        generatedAt: new Date().toISOString(),
        plugins: {
          "eugeniosegala/mako": { downloads: 10, stars: 500, updated: null, root: false },
          "mubaraknumann/unifideck": { downloads: 900, stars: 500, updated: null, root: false },
        },
      },
    }),
  );
  const app = mock(page);
  await app.getByRole("button", { name: "/deckyhub/discover" }).click();
  await browseAll(page);
  const unifideckFirst = async () => {
    const names = await app.getByRole("heading").allTextContents();
    return names.indexOf("Unifideck") < names.indexOf("MAKO Decky");
  };

  // Same stars: the default A to Z puts MAKO Decky first, Then by downloads puts Unifideck first.
  await app.getByLabel("Sort").selectOption("stars");
  await expect(app.getByRole("heading", { name: "Unifideck" })).toBeVisible();
  await expect.poll(unifideckFirst).toBe(false);
  await app.getByLabel("Then by").selectOption("downloads");
  await expect.poll(unifideckFirst).toBe(true);
  await app.getByLabel("Then by").selectOption("za");
  await expect.poll(unifideckFirst).toBe(true);
});

test("Installed lists only installed plugins and handles missing badge data", async ({ page }) => {
  const removePlugin = seedPlugin("e2e-mako", "MAKO - Frame Generation", "1.0.0");
  try {
    await mockMakoReleases(page, [makoRelease("plugin-v2.0.0", "c".repeat(64))]);
    await page.goto("/?preview=/deckyhub/installed&bridge=http://127.0.0.1:8643");
    const app = mock(page);
    await expect(app.getByRole("heading", { name: "MAKO Decky" })).toBeVisible();
    await expect(app.getByRole("heading", { name: "Unifideck", exact: true })).toHaveCount(0);
    await expect(app.getByRole("button", { name: "Manage", exact: true })).toHaveCount(1);
  } finally {
    removePlugin();
  }
  await page.reload();
  await expect(mock(page).getByText("No installed plugins found.")).toBeVisible();
});

test("Installed has Discover's search, sort and category filters but no Status", async ({ page }) => {
  const removeMako = seedPlugin("e2e-mako", "MAKO - Frame Generation", "1.0.0");
  const removeNexus = seedPlugin("e2e-nexus", "Nexus Mods", "1.0.0", "RedRanger14/decky-nexus");
  try {
    await mockMakoReleases(page, [makoRelease("plugin-v2.0.0", "c".repeat(64))]);
    await page.goto("/?preview=/deckyhub/installed&bridge=http://127.0.0.1:8643");
    const app = mock(page);
    await expect(app.getByRole("heading", { name: "MAKO Decky" })).toBeVisible();
    await expect(app.getByRole("heading", { name: /Nexus/ })).toBeVisible();
    await app.getByLabel("Search", { exact: true }).fill("nexus");
    await expect(app.getByRole("heading", { name: "MAKO Decky" })).toHaveCount(0);
    await expect(app.getByRole("heading", { name: /Nexus/ })).toBeVisible();
    // Only installed plugins match, so the Status menu isn't offered and counts no filter.
    await app.getByRole("button", { name: "Filters", exact: true }).click();
    await expect(app.getByLabel("Status")).toHaveCount(0);
    await expect(app.getByLabel("Category")).toBeVisible();
    await app.getByLabel("Search", { exact: true }).fill("no such plugin");
    await app.getByRole("button", { name: /Clear/ }).click();
    await expect(app.getByRole("heading", { name: "MAKO Decky" })).toBeVisible();
  } finally {
    removeMako();
    removeNexus();
  }
});

test("Installed shows Discover's stats and security badges", async ({ page }) => {
  const removePlugin = seedPlugin("e2e-mako", "MAKO - Frame Generation", "1.0.0");
  const sha = "c".repeat(64);
  const url = "https://github.com/eugeniosegala/MAKO/releases/download/plugin-v2.0.0/mako-decky.zip";
  const scannedAt = new Date().toISOString();
  try {
    await mockMakoReleases(page, [makoRelease("plugin-v2.0.0", sha)]);
    await page.route(PLUGIN_STATS_URL, (route) =>
      route.fulfill({
        json: {
          generatedAt: scannedAt,
          plugins: {
            "eugeniosegala/mako": { downloads: 73981, stars: 680, updated: "2024-01-01T00:00:00Z", root: true },
          },
        },
      }),
    );
    await mockVirusScans(page, {
      [url]: {
        sha256: sha,
        result: "clean",
        scannedAt,
        yara: { result: "infected", found: ["ELASTIC_Linux_Trojan_Test"], scannedAt },
      },
    });
    await page.route(METADEFENDER_URL, (route) =>
      route.fulfill({ json: { reports: { [sha]: { state: "complete", flagged: 1, total: 20, dataId: "abc123" } } } }),
    );
    await page.goto("/?preview=/deckyhub/installed&bridge=http://127.0.0.1:8643");
    const app = mock(page);
    const card = app.getByRole("heading", { name: "MAKO Decky" }).locator("..");
    for (const text of ["↓ 74K", "★ 680", "Runs as root", "Threat found · 1/4"])
      await expect(card.getByText(text, { exact: true })).toBeVisible();
    await card.getByRole("button", { name: "Manage", exact: true }).click();
    await mock(page).getByRole("menuitem", { name: "Manage" }).click();
    await expect(app.locator(".steam-modal .deckyhub-scan-yara")).toContainText(
      "Threat found: ELASTIC_Linux_Trojan_Test",
    );
    await expect(app.locator(".steam-modal").getByText("MetaDefender: 1 of 20 engines flagged this ZIP")).toBeVisible();
  } finally {
    removePlugin();
  }
});

test("MetaDefender reports are used only for the selected ZIP hash", async ({ page }) => {
  const sha = "c".repeat(64);
  const url = "https://github.com/eugeniosegala/MAKO/releases/download/plugin-v2.0.0/mako-decky.zip";
  const scannedAt = new Date().toISOString();
  await mockMakoReleases(page, [makoRelease("plugin-v2.0.0", sha)]);
  await mockVirusScans(page, {
    [url]: { sha256: sha, result: "clean", scannedAt, yara: { result: "clean", scannedAt } },
  });
  await page.route(METADEFENDER_URL, (route) =>
    route.fulfill({ json: { reports: { ["d".repeat(64)]: { state: "complete", flagged: 1, total: 20 } } } }),
  );
  await page.goto("/?preview=/deckyhub/discover&bridge=http://127.0.0.1:8643");
  await browseAll(page, "MAKO");
  const app = mock(page);
  const card = app.getByRole("heading", { name: "MAKO Decky" }).locator("..");
  await expect(card.getByText("Not fully scanned · 2/4", { exact: true })).toBeVisible();
  await card.getByRole("button", { name: "Manage", exact: true }).click();
  await mock(page).getByRole("menuitem", { name: "Manage" }).click();
  await expect(app.locator(".steam-modal").getByText(/MetaDefender: \d+ of/)).toHaveCount(0);
  await expect(app.locator(".steam-modal").getByText("MetaDefender: Not scanned yet").first()).toBeVisible();
});

test("The Manage window leads with the checks and the actions, and keeps the report, versions and notes in rows", async ({
  page,
}) => {
  const app = mock(page);
  // The page is already loaded, so set the flag in the app's own frame (see beforeEach).
  await app.locator("body").evaluate(() => {
    (window as unknown as { __keepRowsShut: boolean }).__keepRowsShut = true;
  });
  await app.getByRole("button", { name: "/deckyhub/discover" }).click();
  await browseAll(page, "MAKO");
  await app
    .getByRole("heading", { name: "MAKO Decky" })
    .locator("..")
    .getByRole("button", { name: "Manage", exact: true })
    .click();
  await mock(page).getByRole("menuitem", { name: "Manage" }).click();
  const details = app.locator(".steam-modal .deckyhub-details");
  // What the checks found and the main action are on the first screen; the rest is folded.
  await expect(details.getByText("What the checks found")).toBeVisible();
  await expect(details.getByRole("button", { name: /^Install v/ })).toBeVisible({ timeout: 30_000 });
  for (const title of ["Scan report", "Version", /^What's new in/]) {
    const row = details.locator(".deckyhub-details-row").filter({ hasText: title });
    await expect(row).toHaveCount(1);
  }
  await expect(details.locator(".deckyhub-details-notes")).toHaveCount(0);
  await expect(details.locator(".deckyhub-version-pickers")).toHaveCount(0);
  // The routine and rare actions are behind a More row; the links, Uninstall and Close stay out.
  await expect(details.getByRole("button", { name: "Check for Updates" })).toHaveCount(0);
  await expect(details.getByRole("button", { name: "Close", exact: true })).toBeVisible();
  const moreRow = details.locator(".deckyhub-details-row").filter({ hasText: /^More/ });
  await moreRow.getByRole("button").first().click();
  await expect(details.getByRole("button", { name: "Check for Updates" })).toBeVisible();
  await expect(details.getByRole("button", { name: "Report a problem" })).toBeVisible();
  // A opens a row and A again closes it.
  const notesRow = details.locator(".deckyhub-details-row").filter({ hasText: /^What's new in/ });
  await notesRow.getByRole("button").click();
  await expect(details.locator(".deckyhub-details-notes")).toBeVisible();
  await notesRow.getByRole("button").click();
  await expect(details.locator(".deckyhub-details-notes")).toHaveCount(0);
});

test("The Manage window shows the plugin's description, details and a Repository button", async ({ page }) => {
  await page.route(PLUGIN_STATS_URL, (route) =>
    route.fulfill({
      json: {
        generatedAt: new Date().toISOString(),
        plugins: {
          "eugeniosegala/mako": { downloads: 73981, stars: 680, updated: "2024-01-01T00:00:00Z", root: true },
        },
      },
    }),
  );
  const app = mock(page);
  await app.getByRole("button", { name: "/deckyhub/discover" }).click();
  await browseAll(page, "MAKO");
  await app
    .getByRole("heading", { name: "MAKO Decky" })
    .locator("..")
    .getByRole("button", { name: "Manage", exact: true })
    .click();
  await mock(page).getByRole("menuitem", { name: "Manage" }).click();
  await expect(app.locator(".steam-modal .deckyhub-details-description")).toHaveText(
    "Boosts frame rates with Lossless Scaling frame generation.",
  );
  const meta = app.locator(".steam-modal .deckyhub-details-meta");
  for (const text of ["Frame Generation", "↓ 74K", "★ 680", "Runs as root", "No release in a year"])
    await expect(meta.getByText(text, { exact: true })).toBeVisible();
  // The repository sits beside the name, and the selected release's notes below the description.
  await expect(app.locator(".steam-modal").getByText("eugeniosegala/MAKO", { exact: true })).toBeVisible();
  await expect(app.locator(".steam-modal .deckyhub-details-notes")).toBeVisible();
  await expect(app.locator(".steam-modal").getByRole("button", { name: "Repository" })).toBeVisible();
  // A plugin the official registry lists has a page on deckyhub.com.
  await expect(app.locator(".steam-modal").getByRole("button", { name: "DeckyHub page" })).toBeVisible();
  await expect(app.locator(".steam-modal").getByRole("button", { name: "Search YouTube" })).toBeVisible();
});

test("Discover comes back as it was after a page opens in Steam's browser", async ({ page }) => {
  const app = mock(page);
  await app.getByRole("button", { name: "/deckyhub/discover" }).click();
  await browseAll(page, "MAKO");
  await app
    .getByRole("heading", { name: "MAKO Decky" })
    .locator("..")
    .getByRole("button", { name: "Manage", exact: true })
    .click();
  await mock(page).getByRole("menuitem", { name: "Manage" }).click();
  await app.locator(".steam-modal").getByRole("button", { name: "Repository" }).click();
  await page
    .frames()
    .find((candidate) => candidate !== page.mainFrame())!
    .evaluate(() => (window as unknown as { __expectBrowseReturn: () => void }).__expectBrowseReturn());
  // Steam's browser re-mounts the page on the way back: leave it and return.
  await app.getByRole("button", { name: "/deckyhub/settings" }).click();
  await app.getByRole("button", { name: "/deckyhub/discover" }).click();
  await expect(app.getByLabel("Search")).toHaveValue("MAKO");
  await expect(app.getByRole("heading", { name: "All plugins" })).toBeVisible();
  // Leaving any other way opens Discover on its shelves again.
  await app.getByRole("button", { name: "/deckyhub/settings" }).click();
  await app.getByRole("button", { name: "/deckyhub/discover" }).click();
  await expect(app.getByRole("button", { name: /^All plugins/ })).toBeVisible();
});

test("Plugin details offers focus stops through long release notes", async ({ page }) => {
  await mockMakoReleases(page, [
    { ...makoRelease("plugin-v2.0.0", "c".repeat(64)), body: "Release information for players. ".repeat(60) },
  ]);
  await page.goto("/?preview=/deckyhub/discover&bridge=http://127.0.0.1:8643");
  await browseAll(page, "MAKO");
  const app = mock(page);
  await app
    .getByRole("heading", { name: "MAKO Decky" })
    .locator("..")
    .getByRole("button", { name: "Manage", exact: true })
    .click();
  await mock(page).getByRole("menuitem", { name: "Manage" }).click();
  const details = app.locator(".steam-modal .deckyhub-details");
  await expect(details.locator(".deckyhub-details-description [tabindex='0']")).toHaveCount(1);
  const notes = details.locator(".deckyhub-details-notes [tabindex='0']");
  await expect.poll(() => notes.count()).toBeGreaterThan(1);
  await notes.first().focus();
  await page.keyboard.press("ArrowDown");
  await expect(notes.nth(1)).toBeFocused();
  const install = details.getByRole("button", { name: /Install/ }).first();
  await install.press("y");
  const full = app.locator(".steam-modal").last();
  const fullNotes = full.locator("[data-focusable][tabindex='0']");
  await expect.poll(() => fullNotes.count()).toBeGreaterThan(2);
  await fullNotes.first().focus();
  await page.keyboard.press("ArrowDown");
  await expect(fullNotes.nth(1)).toBeFocused();
});

test("The Manage window shows the selected ZIP's ClamAV and YARA reports, and the full report on request", async ({
  page,
}) => {
  const sha = "c".repeat(64);
  await mockMakoReleases(page, [makoRelease("plugin-v2.0.0", sha)]);
  const scannedAt = new Date().toISOString();
  await mockVirusScans(page, {
    "https://github.com/eugeniosegala/MAKO/releases/download/plugin-v2.0.0/mako-decky.zip": {
      sha256: sha,
      result: "clean",
      engine: "ClamAV 1.4.3",
      signatures: "27806",
      scannedAt,
      yara: { result: "clean", engine: "YARA 4.5.0", signatures: "YARA Forge core 2026-11-01", scannedAt },
    },
  });
  const app = mock(page);
  await app.getByRole("button", { name: "/deckyhub/discover" }).click();
  await browseAll(page, "MAKO");
  await app
    .getByRole("heading", { name: "MAKO Decky" })
    .locator("..")
    .getByRole("button", { name: "Manage", exact: true })
    .click();
  await mock(page).getByRole("menuitem", { name: "Manage" }).click();
  const scan = app.locator(".steam-modal .deckyhub-virus-scan");
  await expect(scan.locator(".deckyhub-scan-clamav")).toContainText("ClamAV: No threats found");
  await expect(scan.locator(".deckyhub-scan-clamav")).toContainText("today");
  await expect(scan.locator(".deckyhub-scan-yara")).toContainText("YARA: No threats found");
  await expect(scan.locator(".deckyhub-scan-yara")).toContainText("today");
  await scan.getByRole("button", { name: "Scan report", exact: true }).click();
  const report = app.locator(".steam-modal").filter({ hasText: "Virus scan report" });
  for (const text of [
    "File: mako-decky.zip",
    `SHA-256: ${sha}`,
    "Scanner: ClamAV 1.4.3, signatures 27806",
    "Scanner: YARA 4.5.0, rules YARA Forge core 2026-11-01",
  ])
    await expect(report.getByText(text, { exact: true })).toBeVisible();
});

test("YARA's verdict counts too, and a report from before YARA says it hasn't scanned the ZIP", async ({ page }) => {
  const url = "https://github.com/eugeniosegala/MAKO/releases/download/plugin-v2.0.0/mako-decky.zip";
  await mockMakoReleases(page, [makoRelease("plugin-v2.0.0", "c".repeat(64))]);
  const scannedAt = new Date().toISOString();
  await mockVirusScans(page, {
    [url]: {
      sha256: "c".repeat(64),
      result: "clean",
      scannedAt,
      yara: { result: "infected", found: ["ELASTIC_Linux_Trojan_Test"], scannedAt },
    },
  });
  const app = mock(page);
  await app.getByRole("button", { name: "/deckyhub/discover" }).click();
  await browseAll(page, "MAKO");
  const mako = app.getByRole("heading", { name: "MAKO Decky" }).locator("..");
  await expect(mako.getByText("Threat found · 1/4", { exact: true })).toBeVisible();
  await mako.getByRole("button", { name: "Manage", exact: true }).click();
  await mock(page).getByRole("menuitem", { name: "Manage" }).click();
  const scan = app.locator(".steam-modal .deckyhub-virus-scan");
  await expect(scan.locator(".deckyhub-scan-yara")).toContainText("YARA: Threat found: ELASTIC_Linux_Trojan_Test");
  await expect(scan.getByText(/decide for yourself/)).toBeVisible();

  await page.unroute(VIRUS_SCANS_URL);
  await mockVirusScans(page, { [url]: { sha256: "c".repeat(64), result: "clean", scannedAt } });
  await page.reload();
  await app.getByRole("button", { name: "/deckyhub/discover" }).click();
  await browseAll(page, "MAKO");
  await expect(mako.getByText("Not fully scanned · 1/4", { exact: true })).toBeVisible();
  await mako.getByRole("button", { name: "Manage", exact: true }).click();
  await mock(page).getByRole("menuitem", { name: "Manage" }).click();
  await expect(scan.locator(".deckyhub-scan-clamav")).toContainText("ClamAV: No threats found");
  await expect(scan.locator(".deckyhub-scan-yara")).toContainText("YARA: Not scanned yet");
});

test("Plugin Details keeps an unscanned ZIP inside DeckyHub", async ({ page }) => {
  const sha = "C".repeat(64);
  await mockMakoReleases(page, [makoRelease("plugin-v2.0.0", sha)]);
  await mockVirusScans(page, {});
  const app = mock(page);
  await app.getByRole("button", { name: "/deckyhub/discover" }).click();
  await browseAll(page, "MAKO");
  await app
    .getByRole("heading", { name: "MAKO Decky" })
    .locator("..")
    .getByRole("button", { name: "Manage", exact: true })
    .click();
  await mock(page).getByRole("menuitem", { name: "Manage" }).click();
  const scan = app.locator(".steam-modal .deckyhub-virus-scan");
  await expect(scan.getByText(/^Not scanned yet. New releases/)).toBeVisible();
  await expect(scan.getByRole("button", { name: "VirusTotal", exact: true })).toHaveCount(0);
  await scan.getByRole("button", { name: "Scan report", exact: true }).click();
  await expect(app.locator(".steam-modal").getByRole("button", { name: "VirusTotal", exact: true })).toBeVisible();
  await expect(scan.getByRole("button", { name: "Copy ZIP link", exact: true })).toHaveCount(0);
  await expect(scan.getByRole("button", { name: "Scan link on VirusTotal", exact: true })).toHaveCount(0);
});

test("Plugin Details lets users review ClamAV and YARA reports", async ({ page }) => {
  const zip = "https://github.com/eugeniosegala/MAKO/releases/download/plugin-v2.0.0/mako-decky.zip";
  await mockMakoReleases(page, [makoRelease("plugin-v2.0.0", "c".repeat(64))]);
  const scannedAt = new Date().toISOString();
  await mockVirusScans(page, {
    [zip]: {
      sha256: "c".repeat(64),
      result: "clean",
      scannedAt,
      yara: { result: "infected", found: ["ELASTIC_Linux_Trojan_Test"], scannedAt },
    },
  });
  const app = mock(page);
  await app.getByRole("button", { name: "/deckyhub/discover" }).click();
  await browseAll(page, "MAKO");
  const manage = app
    .getByRole("heading", { name: "MAKO Decky" })
    .locator("..")
    .getByRole("button", { name: "Manage", exact: true });
  await manage.click();
  await mock(page).getByRole("menuitem", { name: "Manage" }).click();
  const scan = app.locator(".steam-modal .deckyhub-virus-scan");
  await scan.getByRole("button", { name: "Scan report", exact: true }).click();
  const report = app.locator(".steam-modal").last();
  await expect(report.getByText("ClamAV: No threats found", { exact: true })).toBeVisible();
  await expect(report.getByText("YARA: Threat found: ELASTIC_Linux_Trojan_Test", { exact: true })).toBeVisible();
  const stops = report.locator("[data-focusable][tabindex='0']");
  await stops.first().focus();
  await page.keyboard.press("ArrowDown");
  await expect(stops.nth(1)).toBeFocused();
});

test("The Manage window says when ClamAV found something, and never calls an unscanned ZIP clean", async ({ page }) => {
  const url = "https://github.com/eugeniosegala/MAKO/releases/download/plugin-v2.0.0/mako-decky.zip";
  await mockMakoReleases(page, [makoRelease("plugin-v2.0.0", "c".repeat(64))]);
  await mockVirusScans(page, {
    [url]: {
      sha256: "c".repeat(64),
      result: "infected",
      found: ["Unix.Trojan.Test-1"],
      scannedAt: new Date().toISOString(),
    },
  });
  const app = mock(page);
  await app.getByRole("button", { name: "/deckyhub/discover" }).click();
  await browseAll(page, "MAKO");
  const manage = app
    .getByRole("heading", { name: "MAKO Decky" })
    .locator("..")
    .getByRole("button", { name: "Manage", exact: true });
  await manage.click();
  await mock(page).getByRole("menuitem", { name: "Manage" }).click();
  await expect(
    app.locator(".steam-modal .deckyhub-virus-scan").getByText("ClamAV: Threat found: Unix.Trojan.Test-1"),
  ).toBeVisible();

  // A report for a ZIP since replaced under the same name (another SHA-256) doesn't count.
  await page.unroute(VIRUS_SCANS_URL);
  await mockVirusScans(page, {
    [url]: { sha256: "d".repeat(64), result: "clean", scannedAt: new Date().toISOString() },
  });
  await page.reload();
  await app.getByRole("button", { name: "/deckyhub/discover" }).click();
  await browseAll(page, "MAKO");
  await manage.click();
  await mock(page).getByRole("menuitem", { name: "Manage" }).click();
  const scan = app.locator(".steam-modal .deckyhub-virus-scan");
  await expect(scan.getByText(/^Not scanned yet. New releases/)).toBeVisible();
  await expect(scan.getByText("No threats found", { exact: false })).toHaveCount(0);
});

test("An unverified scan does not present a clean verdict as belonging to the selected ZIP", async ({ page }) => {
  const url = "https://github.com/eugeniosegala/MAKO/releases/download/plugin-v2.0.0/mako-decky.zip";
  const release = makoRelease("plugin-v2.0.0", "c".repeat(64));
  release.assets[0].digest = "";
  await mockMakoReleases(page, [release]);
  await mockVirusScans(page, { [url]: { sha256: "d".repeat(64), result: "clean" } });
  const app = mock(page);
  await app.getByRole("button", { name: "/deckyhub/discover" }).click();
  await browseAll(page, "MAKO");
  await app
    .getByRole("heading", { name: "MAKO Decky" })
    .locator("..")
    .getByRole("button", { name: "Manage", exact: true })
    .click();
  await mock(page).getByRole("menuitem", { name: "Manage" }).click();
  const scan = app.locator(".steam-modal .deckyhub-virus-scan");
  await expect(scan.getByText("This report may describe a different ZIP; the match is unverified.")).toBeVisible();
  await expect(scan.getByText("No threats found", { exact: false })).toHaveCount(0);
  await scan.getByRole("button", { name: "Scan report" }).click();
  const report = app.locator(".steam-modal").last();
  await expect(report.getByText("This report may describe a different ZIP; the match is unverified.")).toBeVisible();
});

test("A delayed VirusTotal response follows the selected release", async ({ page }) => {
  const first = "c".repeat(64),
    second = "d".repeat(64);
  await mockMakoReleases(page, [makoRelease("plugin-v2.0.0", first, "02"), makoRelease("plugin-v1.0.0", second, "01")]);
  await mockVirusScans(page, {});
  let releaseReport!: () => void;
  const gate = new Promise<void>((resolve) => {
    releaseReport = resolve;
  });
  let requestStarted!: () => void;
  const started = new Promise<void>((resolve) => {
    requestStarted = resolve;
  });
  await page.route(
    "https://raw.githubusercontent.com/mazillka/deckyhub-registry/virustotal-reports/reports.json",
    async (route) => {
      requestStarted();
      await gate;
      await route.fulfill({
        json: {
          reports: {
            [first]: { state: "complete", stats: { malicious: 5, suspicious: 0, harmless: 0, undetected: 10 } },
            [second]: { state: "complete", stats: { malicious: 1, suspicious: 0, harmless: 0, undetected: 10 } },
          },
        },
      });
    },
  );
  try {
    const app = mock(page);
    await app.getByRole("button", { name: "/deckyhub/discover" }).click();
    await browseAll(page, "MAKO");
    await app
      .getByRole("heading", { name: "MAKO Decky" })
      .locator("..")
      .getByRole("button", { name: "Manage", exact: true })
      .click();
    await mock(page).getByRole("menuitem", { name: "Manage" }).click();
    await started;
    const modal = app.locator(".steam-modal .deckyhub-details");
    await modal.getByLabel("Version").selectOption("plugin-v1.0.0");
    releaseReport();
    await expect(modal.getByText("VirusTotal: 1 of 11 engines flagged this ZIP")).toBeVisible();
    await expect(modal.getByText("VirusTotal: 5 of 15 engines flagged this ZIP")).toHaveCount(0);
  } finally {
    releaseReport();
  }
});

test("VirusTotal pending and error reports are shown separately", async ({ page }) => {
  const first = "c".repeat(64),
    second = "d".repeat(64);
  await mockMakoReleases(page, [makoRelease("plugin-v2.0.0", first, "02"), makoRelease("plugin-v1.0.0", second, "01")]);
  await mockVirusScans(page, {});
  await page.route(
    "https://raw.githubusercontent.com/mazillka/deckyhub-registry/virustotal-reports/reports.json",
    (route) =>
      route.fulfill({
        json: {
          reports: {
            [first]: { state: "pending" },
            [second]: { state: "error" },
          },
        },
      }),
  );
  const app = mock(page);
  await app.getByRole("button", { name: "/deckyhub/discover" }).click();
  await browseAll(page, "MAKO");
  await app
    .getByRole("heading", { name: "MAKO Decky" })
    .locator("..")
    .getByRole("button", { name: "Manage", exact: true })
    .click();
  await mock(page).getByRole("menuitem", { name: "Manage" }).click();
  const modal = app.locator(".steam-modal .deckyhub-details");
  await expect(modal.getByText("VirusTotal: Scan pending")).toBeVisible();
  await modal.getByLabel("Version").selectOption("plugin-v1.0.0");
  await expect(modal.getByText("VirusTotal: Couldn't be scanned")).toBeVisible();
});

test("A ZIP the registry has no report for says Not scanned yet, not pending", async ({ page }) => {
  // The registry scans only each plugin's newest ZIPs, so an older version may never get a report.
  const first = "c".repeat(64),
    second = "d".repeat(64);
  await mockMakoReleases(page, [makoRelease("plugin-v2.0.0", first, "02"), makoRelease("plugin-v1.0.0", second, "01")]);
  await mockVirusScans(page, {});
  await page.route(
    "https://raw.githubusercontent.com/mazillka/deckyhub-registry/virustotal-reports/reports.json",
    (route) => route.fulfill({ json: { reports: { [first]: { state: "pending" } } } }),
  );
  await page.route(METADEFENDER_URL, (route) =>
    route.fulfill({ json: { reports: { [first]: { state: "waiting" } } } }),
  );
  const app = mock(page);
  await app.getByRole("button", { name: "/deckyhub/discover" }).click();
  await browseAll(page, "MAKO");
  await app
    .getByRole("heading", { name: "MAKO Decky" })
    .locator("..")
    .getByRole("button", { name: "Manage", exact: true })
    .click();
  await mock(page).getByRole("menuitem", { name: "Manage" }).click();
  const modal = app.locator(".steam-modal .deckyhub-details");
  await expect(modal.getByText("VirusTotal: Scan pending")).toBeVisible();
  await expect(modal.getByText("MetaDefender: Scan pending")).toBeVisible();
  await modal.getByLabel("Version").selectOption("plugin-v1.0.0");
  await expect(modal.getByText("VirusTotal: Not scanned yet")).toBeVisible();
  await expect(modal.getByText("MetaDefender: Not scanned yet")).toBeVisible();
});

test("Unavailable scan data and unsupported VirusTotal ZIPs are distinct", async ({ page }) => {
  const sha = "c".repeat(64);
  await mockMakoReleases(page, [makoRelease("plugin-v2.0.0", sha)]);
  await page.route(VIRUS_SCANS_URL, (route) => route.fulfill({ status: 503 }));
  await page.route(
    "https://raw.githubusercontent.com/mazillka/deckyhub-registry/virustotal-reports/reports.json",
    (route) => route.fulfill({ json: { reports: { [sha]: { state: "unsupported" } } } }),
  );
  const app = mock(page);
  await app.getByRole("button", { name: "/deckyhub/discover" }).click();
  await browseAll(page, "MAKO");
  await app
    .getByRole("heading", { name: "MAKO Decky" })
    .locator("..")
    .getByRole("button", { name: "Manage", exact: true })
    .click();
  await mock(page).getByRole("menuitem", { name: "Manage" }).click();
  const scan = app.locator(".steam-modal .deckyhub-virus-scan");
  await expect(scan.getByText("Report unavailable", { exact: true })).toBeVisible();
  await expect(scan.getByText("VirusTotal: ZIP is too large for VirusTotal")).toBeVisible();
});

test("A failed scan shows why, and Install stays the user's choice", async ({ page }) => {
  const url = "https://github.com/eugeniosegala/MAKO/releases/download/plugin-v2.0.0/mako-decky.zip";
  await mockMakoReleases(page, [makoRelease("plugin-v2.0.0", "c".repeat(64))]);
  await mockVirusScans(page, {
    [url]: {
      sha256: "c".repeat(64),
      result: "error",
      reason: "Couldn't download it: HTTP Error 404",
      scannedAt: new Date().toISOString(),
    },
  });
  const app = mock(page);
  await app.getByRole("button", { name: "/deckyhub/discover" }).click();
  await browseAll(page, "MAKO");
  await app
    .getByRole("heading", { name: "MAKO Decky" })
    .locator("..")
    .getByRole("button", { name: "Manage", exact: true })
    .click();
  await mock(page).getByRole("menuitem", { name: "Manage" }).click();
  const scan = app.locator(".steam-modal .deckyhub-virus-scan");
  await expect(scan.getByText("ClamAV: Couldn't be scanned")).toBeVisible();
  await expect(scan.getByText("Couldn't download it: HTTP Error 404")).toBeVisible();
  await expect(scan.getByText(/decide for yourself/)).toBeVisible();
  // The scan informs; it never takes the Install button away.
  await expect(
    app
      .locator(".steam-modal")
      .getByRole("button", { name: /Install/ })
      .first(),
  ).toBeEnabled();
  await scan.getByRole("button", { name: "Scan report", exact: true }).click();
  await expect(
    app
      .locator(".steam-modal")
      .filter({ hasText: "Virus scan report" })
      .getByText("Reason: Couldn't download it: HTTP Error 404", { exact: true }),
  ).toBeVisible();
});

test("DeckyHub's update window shows its release's ClamAV report and how releases are checked", async ({ page }) => {
  await mockDeckyHubReleases(page, [deckyHubRelease("v9.9.9", { sha: "b" })]);
  await mockVirusScans(page, {
    [deckyHubZipUrl("v9.9.9")]: { sha256: "b".repeat(64), result: "clean", scannedAt: new Date().toISOString() },
  });
  await page.goto("/?bridge=http://127.0.0.1:8643");
  const app = mock(page);
  await app.locator(".qam-content").getByRole("button", { name: "DeckyHub Update", exact: true }).click();
  const scan = app.locator(".steam-modal .deckyhub-virus-scan");
  await expect(scan.getByText("ClamAV: No threats found")).toBeVisible();
  await expect(
    scan.getByText(/scanned with ClamAV, VirusTotal and MetaDefender before it's published.*GitHub CodeQL/),
  ).toBeVisible();
});

test("Discover cards show the ClamAV verdict for the release they install, and the badge notice explains it", async ({
  page,
}) => {
  const url = "https://github.com/eugeniosegala/MAKO/releases/download/plugin-v2.0.0/mako-decky.zip";
  await mockMakoReleases(page, [makoRelease("plugin-v2.0.0", "c".repeat(64))]);
  await mockVirusScans(page, {
    [url]: {
      sha256: "c".repeat(64),
      result: "infected",
      found: ["Unix.Trojan.Test-1"],
      scannedAt: new Date().toISOString(),
    },
  });
  const app = mock(page);
  await app.getByRole("button", { name: "/deckyhub/discover" }).click();
  await browseAll(page);
  await app.getByRole("button", { name: "Grid", exact: true }).click();
  await app.getByLabel("Search").fill("MAKO");
  const mako = app.getByRole("heading", { name: "MAKO Decky" }).locator("..");
  await expect(mako.getByText("Threat found · 0/4", { exact: true })).toBeVisible();
  await app.getByLabel("Search").fill("Unifideck");
  // No report yet: no badge, rather than a guess.
  await expect(
    app.getByRole("heading", { name: "Unifideck" }).locator("..").locator(".deckyhub-scan-badge"),
  ).toHaveCount(0);

  await app.locator(".deckyhub-badge-notice").getByRole("button", { name: "More", exact: true }).click();
  const legend = app.locator(".deckyhub-scan-legend");
  for (const [badge, meaning] of [
    ["Nothing flagged", "isn't proof of safety"],
    ["Threat found", "decide for yourself"],
    ["Not fully scanned", "Manage says why"],
  ])
    await expect(legend.getByText(badge, { exact: true }).locator("..")).toContainText(meaning);
});

test("store-only plugins show Decky Store guidance and never expose old GitHub release actions", async ({ page }) => {
  test.setTimeout(60000);
  const storeApp = {
    id: "junkstore",
    name: "Junk-Store",
    repo: "ebenbruyns/junkstore",
    category: "Game Libraries",
    detect: { type: "decky-plugin", names: ["Junk-Store"] },
    asset: { include: [".zip"], exclude: ["source"] },
    assets: [],
    installedVersion: null,
    store: true,
  };
  await page.route(BRIDGE_URL, (route) => {
    const request = route.request();
    if (request.method() === "POST" && request.postDataJSON()?.route === "get_apps")
      return route.fulfill({
        json: {
          ok: true,
          result: {
            apps: [storeApp, { ...storeApp, id: "mako", name: "MAKO Decky", repo: "eugeniosegala/MAKO", store: false }],
          },
        },
        headers: { "Access-Control-Allow-Origin": "*" },
      });
    return route.continue();
  });
  await page.route(PLUGIN_STATS_URL, (route) =>
    route.fulfill({
      json: {
        generatedAt: new Date().toISOString(),
        plugins: {
          "ebenbruyns/junkstore": { root: true, warnings: ["not-in-source"] },
          "eugeniosegala/mako": { root: true, warnings: ["not-in-source"] },
        },
      },
    }),
  );
  await page.route(RELEASE_INDEX_URL, (route) => {
    return route.fulfill({
      json: {
        generatedAt: new Date().toISOString(),
        releases: {
          [storeApp.repo.toLowerCase()]: [
            {
              tag_name: "v99.0.0",
              html_url: `https://github.com/${storeApp.repo}/releases/tag/v99.0.0`,
              prerelease: false,
              published_at: new Date().toISOString(),
              assets: [
                {
                  name: "legacy.zip",
                  browser_download_url: `https://github.com/${storeApp.repo}/releases/download/v99.0.0/legacy.zip`,
                  size: 1234,
                  digest: `sha256:${"d".repeat(64)}`,
                },
              ],
            },
          ],
        },
      },
    });
  });
  const app = mock(page);
  await page.goto("/?preview=/deckyhub/discover&bridge=http://127.0.0.1:8643", { waitUntil: "domcontentloaded" });

  const card = app.locator(".deckyhub-focus-ring").filter({ hasText: storeApp.name }).first();
  await expect(card.getByText("Install this plugin from Decky Loader's Store.", { exact: true })).toBeVisible({
    timeout: 20000,
  });
  for (const badge of ["Runs as root", "Very high risk: Download includes code that is not in GitHub", "Threat found"])
    await expect(card.getByText(badge, { exact: true })).toHaveCount(0);
  await card.getByRole("button", { name: "Manage", exact: true }).click();
  await mock(page).getByRole("menuitem", { name: "Manage" }).click();
  const modal = app.locator(".steam-modal");
  await expect(
    modal.getByText("Open Decky Loader's Quick Access menu (plug icon) and choose Store.", { exact: true }),
  ).toBeVisible();
  await expect(modal.getByText(`Search for ${storeApp.name}.`, { exact: true })).toBeVisible();
  await expect(modal.getByText("Press Install.", { exact: true })).toBeVisible();
  await expect(modal.getByText("Version", { exact: true })).toHaveCount(0);
  await expect(modal.getByText("Check for Updates", { exact: true })).toHaveCount(0);
  await expect(modal.getByText("Download ZIP", { exact: true })).toHaveCount(0);
  await expect(modal.getByRole("button", { name: /^Install/ })).toHaveCount(0);
  await expect(modal.locator(".deckyhub-virus-scan")).toHaveCount(0);
  await modal.getByRole("button", { name: "Close", exact: true }).click();
  const normalCard = app.locator(".deckyhub-focus-ring").filter({ hasText: "MAKO Decky" }).first();
  await expect(
    normalCard.getByText("Very high risk: Download includes code that is not in GitHub", { exact: true }),
  ).toBeVisible();
  await page.route(/api\.github\.com\/search\/repositories/, (route) =>
    route.fulfill({ json: { items: [{ full_name: storeApp.repo, description: "Junk Store", stargazers_count: 1 }] } }),
  );
  await page.goto("/?preview=/deckyhub/search&bridge=http://127.0.0.1:8643", { waitUntil: "domcontentloaded" });
  await app.getByLabel("Search GitHub").fill("junk");
  await app.getByRole("button", { name: "Search", exact: true }).click();
  const searchResult = app.locator(".deckyhub-focus-ring").filter({ hasText: "junkstore" }).first();
  await searchResult.getByRole("button", { name: "Install", exact: true }).click();
  await expect(modal.getByText("Search for Junk-Store.", { exact: true })).toBeVisible();
});

for (const [uiStyle, layout] of [
  ["default", "list"],
  ["default", "grid"],
  ["v2", "list"],
  ["experimental", "list"],
] as const) {
  test(`Search shows readable store guidance (${uiStyle}, ${layout})`, async ({ page, request }) => {
    const headers = { Origin: "http://127.0.0.1:5183" };
    const settings = (
      await (await request.post(BRIDGE_URL, { data: { route: "get_settings", args: [] }, headers })).json()
    ).result;
    const saveSettings = (next: typeof settings) =>
      request.post(BRIDGE_URL, { data: { route: "save_settings", args: [next] }, headers });
    const storeApp = {
      id: "junkstore",
      name: "Junk-Store",
      repo: "ebenbruyns/junkstore",
      category: "Game Libraries",
      description: "Play games from other libraries.",
      store: true,
    };
    const activityApp = {
      id: "store-activity",
      name: "Store Activity",
      repo: "example/store-activity",
      category: "Utilities",
      store: true,
    };
    const uncountedApp = {
      id: "store-uncounted",
      name: "Uncounted",
      repo: "example/store-uncounted",
      category: "Utilities",
      store: true,
    };
    const regularApp = { id: "other", name: "Other", repo: "example/other", store: false };
    const apps = [storeApp, activityApp, uncountedApp, regularApp].map((app) => ({
      asset: { include: [".zip"], exclude: ["source"] },
      assets: [],
      detect: { type: "decky-plugin" },
      ...app,
    }));
    const installRequests: string[] = [];
    const releaseRequests: string[] = [];
    page.on("request", (request) => {
      const url = request.url().toLowerCase();
      if (url.includes("api.github.com/repos/ebenbruyns/junkstore/releases")) releaseRequests.push(url);
    });
    await recordInstalls(page);
    await page.route(BRIDGE_URL, (route) => {
      const req = route.request();
      const method = req.method() === "POST" ? req.postDataJSON()?.route : undefined;
      if (["stage_install", "download_asset", "add_custom_repo"].includes(method)) installRequests.push(method);
      if (method === "get_apps")
        return route.fulfill({
          json: { ok: true, result: { apps } },
          headers: { "Access-Control-Allow-Origin": "*" },
        });
      return route.continue();
    });
    const mockStats = (route: Route) =>
      route.fulfill({
        json: {
          generatedAt: new Date().toISOString(),
          plugins: {
            [storeApp.repo]: { downloads: 400, stars: 87, store: { downloads: 123 } },
            [activityApp.repo]: {
              downloads: 300,
              store: { downloads: 100, activity: { downloads: 100, updates: 50 } },
            },
            [uncountedApp.repo]: { downloads: 300 },
            "another/store-uncounted": { store: { downloads: 200 } },
          },
        },
      });
    await page.route(PLUGIN_STATS_URL, mockStats);
    await page.route(PRERELEASE_STATS_URL, mockStats);
    await page.route("https://api.github.com/search/repositories**", (route) =>
      route.fulfill({ json: { items: apps.map(({ repo }) => ({ full_name: repo.toUpperCase() })) } }),
    );
    await page.addInitScript((chosenLayout) => {
      localStorage.setItem("deckyhub-layout-list-default", "1");
      localStorage.setItem("deckyhub-layout", chosenLayout);
    }, layout);
    try {
      await saveSettings({ ...settings, uiStyle });
      await page.goto("/?preview=/deckyhub/search&bridge=http://127.0.0.1:8643");
      const app = mock(page);
      if (uiStyle === "experimental") await expect(app.locator(".dh-exp-nav")).toBeVisible();
      if (uiStyle === "v2") await expect(app.locator(".deckyhub-v2-tabs")).toBeVisible();
      const field = app.getByLabel("Search GitHub");
      await field.fill("junk");
      await field.press("Enter");

      const rowFor = (repo: string) =>
        app.locator(".deckyhub-focus-ring").filter({ has: app.getByRole("heading", { name: repo.toUpperCase() }) });
      const row = rowFor(storeApp.repo);
      await expect(row).toBeVisible();
      if (uiStyle === "default") {
        if (layout === "list") await expect(row).toHaveClass(/deckyhub-search-row/);
        else await expect(row).not.toHaveClass(/deckyhub-search-row/);
      }
      if (uiStyle === "experimental") await expect(row).toHaveClass(/dh-exp-row/);
      await expect(row.getByRole("button", { name: "Add", exact: true })).toHaveCount(0);
      await row.getByRole("button", { name: "Install", exact: true }).click();
      const modal = app.locator(".steam-modal");
      await expect(modal.getByText(storeApp.name, { exact: true })).toBeVisible();
      await expect(modal.getByText(storeApp.category, { exact: true })).toBeVisible();
      await expect(modal.getByText(storeApp.description, { exact: true })).toBeVisible();
      await expect(modal.getByText("Install from the Decky Store", { exact: true })).toBeVisible();
      await expect(modal.getByText(/GitHub 400 · Decky store 123/)).toBeVisible();
      await expect(modal.getByText("↓ 523", { exact: true })).toHaveAttribute("title", /400 GitHub downloads/);
      await expect(modal.getByText(/Combined approximate activity: 523/)).toBeVisible();
      await expect(modal.getByTitle("87 GitHub stars")).toHaveText("★ 87");
      await expect(modal.getByRole("button", { name: "Repository", exact: true })).toBeVisible();
      for (const instruction of [
        "This plugin is distributed through the Decky Store. GitHub releases may be outdated; install it from the Decky Store.",
        "Open Decky Loader's Quick Access menu (plug icon) and choose Store.",
        `Search for ${storeApp.name}.`,
        "Press Install.",
      ]) {
        const line = modal.getByText(instruction, { exact: true });
        await expect(line).toBeVisible();
      }
      await expect(modal.getByRole("button", { name: /^(Install|Download ZIP|Version)/ })).toHaveCount(0);
      const close = () => modal.getByRole("button", { name: "Close", exact: true }).click();
      await close();

      await rowFor(activityApp.repo).getByRole("button", { name: "Install", exact: true }).click();
      await expect(
        modal.getByText("Decky store activity (downloads + updates): 150; matched by name, repeats included"),
      ).toBeVisible();
      await expect(modal.getByText(/GitHub 300 · Decky store 150/)).toBeVisible();
      await expect(modal.getByText(/Combined approximate activity: 450/)).toBeVisible();
      await close();

      await rowFor(uncountedApp.repo).getByRole("button", { name: "Install", exact: true }).click();
      await expect(modal.getByText("Search for Uncounted.", { exact: true })).toBeVisible();
      await expect(modal.getByText("↓ 300", { exact: true })).toHaveAttribute("title", /300 GitHub downloads/);
      await expect(modal.getByTitle(/GitHub stars/)).toHaveCount(0);
      await expect(modal.getByText(/· Decky store|Decky store activity/)).toHaveCount(0);
      await close();
      await expect(rowFor(regularApp.repo).getByRole("button", { name: "Install", exact: true })).toBeVisible();
      expect(installRequests).toEqual([]);
      expect(releaseRequests).toEqual([]);
      expect(
        await pluginFrame(page).evaluate(() => (window as unknown as { __installCalls: unknown[][] }).__installCalls),
      ).toEqual([]);
    } finally {
      await saveSettings(settings);
    }
  });
}

test("Discover shows the registry's audit warnings next to Runs as root and explains each one", async ({ page }) => {
  await page.route(PLUGIN_STATS_URL, (route) =>
    route.fulfill({
      json: {
        generatedAt: new Date().toISOString(),
        plugins: {
          "eugeniosegala/mako": {
            downloads: 73981,
            stars: 680,
            updated: new Date().toISOString(),
            root: true,
            fork: "original/mako",
            ai: ["AGENTS.md", "CLAUDE.md"],
            warnings: ["private-data", "not-in-source", "some-future-warning"],
          },
          // A newer pre-release's warnings show only to people on the pre-release channel.
          "mubaraknumann/unifideck": {
            downloads: 110541,
            stars: 1410,
            updated: new Date().toISOString(),
            root: false,
            prereleaseWarnings: ["blocked"],
          },
        },
      },
    }),
  );
  const app = mock(page);
  await app.getByRole("button", { name: "/deckyhub/discover" }).click();
  await browseAll(page);
  await app.getByRole("button", { name: "Grid", exact: true }).click();
  await app.getByLabel("Sort").selectOption("downloads");
  const mako = app.getByRole("heading", { name: "MAKO Decky" }).locator("..");
  const unifideck = app.getByRole("heading", { name: "Unifideck" }).locator("..");
  for (const text of [
    "Runs as root",
    "Reads private data",
    "Very high risk: Download includes code that is not in GitHub",
  ])
    await expect(mako.getByText(text, { exact: true })).toBeVisible();
  // A fork the registry lists says so, and what it's a fork of.
  await expect(mako.getByText("Fork", { exact: true })).toHaveAttribute("title", "Fork of original/mako");
  await expect(unifideck.getByText("Fork", { exact: true })).toHaveCount(0);
  // A repository set up for AI coding assistants gets the AI badge, naming the files.
  await expect(mako.locator(".deckyhub-ai-badge")).toHaveText("AI");
  await expect(mako.locator(".deckyhub-ai-badge")).toHaveAttribute(
    "title",
    /Likely developed with AI help \(AGENTS\.md, CLAUDE\.md\)/,
  );
  await expect(unifideck.locator(".deckyhub-ai-badge")).toHaveCount(0);
  // A warning this release doesn't know yet (the registry adds them first) shows nothing.
  await expect(mako.getByText("some-future-warning")).toHaveCount(0);
  await expect(unifideck.getByText("Blocked by audit")).toHaveCount(0);

  // Tooltips never show on a Deck, so More on the badge notice says what every warning means.
  await expect(app.locator(".deckyhub-warning-legend")).toHaveCount(0);
  await app.locator(".deckyhub-badge-notice").getByRole("button", { name: "More", exact: true }).click();
  const legend = app.locator(".deckyhub-warning-legend");
  await expect(legend).toContainText("Decky Extended Plugins' automated audit");
  await expect(legend.getByRole("button", { name: "Open Decky Extended Plugins audit" })).toBeVisible();
  await expect(app.locator(".deckyhub-fork-legend")).toContainText("carries a plugin on after its original stopped");
  await expect(app.locator(".deckyhub-ai-legend")).toContainText("no badge doesn't mean no AI was used");
  for (const [badge, meaning] of [
    ["Blocked by audit", "suspected malware"],
    ["Reads private data", "Steam login data"],
    ["Changes system startup", "keep working outside Decky"],
    ["Very high risk: Download includes code that is not in GitHub", "could not match to the published source"],
    ["Hidden code", "encoded or packed code"],
    ["Skips HTTPS checks", "certificate checks"],
    ["Runs downloaded scripts", "downloads a script"],
    ["Known vulnerabilities", "published security flaws"],
  ])
    await expect(legend.getByText(badge, { exact: true }).locator("..")).toContainText(meaning);

  // The Manage window shows them too.
  await mako.getByRole("button", { name: "Manage", exact: true }).click();
  await mock(page).getByRole("menuitem", { name: "Manage" }).click();
  const meta = app.locator(".steam-modal .deckyhub-details-meta");
  for (const text of ["Reads private data", "Very high risk: Download includes code that is not in GitHub"])
    await expect(meta.getByText(text, { exact: true })).toBeVisible();
});

test("Experimental's list rows show the plugin's badges", async ({ page }) => {
  const stats = (route: Route) =>
    route.fulfill({
      json: {
        generatedAt: new Date().toISOString(),
        plugins: { "eugeniosegala/mako": { downloads: 10, root: true, warnings: ["obfuscated"] } },
      },
    });
  await page.route(PLUGIN_STATS_URL, stats);
  await page.route(PRERELEASE_STATS_URL, stats);
  await page.addInitScript(() => {
    localStorage.setItem("deckyhub-layout-list-default", "1");
    localStorage.setItem("deckyhub-layout", "list");
  });
  const { result: before } = await bridgeCall(page, "get_settings");
  try {
    await bridgeCall(page, "save_settings", { ...before, uiStyle: "experimental" });
    await page.goto("/?preview=/deckyhub/discover&bridge=http://127.0.0.1:8643");
    const app = mock(page);
    // Experimental's filters are always open, so browseAll's Filters button isn't there.
    await app.getByRole("button", { name: /^All plugins/ }).click();
    await app.getByLabel("Sort").selectOption("downloads");
    const row = app.locator(".dh-exp-row").filter({ has: app.getByRole("heading", { name: "MAKO Decky" }) });
    // Cards rows show the same counts as the other styles.
    await expect(row).toContainText("↓ 10", { timeout: 30_000 });
    for (const badge of ["Runs as root", "Hidden code"])
      await expect(row.getByText(badge, { exact: true })).toBeVisible();
  } finally {
    await bridgeCall(page, "save_settings", before);
  }
});

test("A repository under 30 days old gets the New project badge, explained in the legend", async ({ page }) => {
  const day = 24 * 60 * 60 * 1000;
  await page.route(PLUGIN_STATS_URL, (route) =>
    route.fulfill({
      json: {
        generatedAt: new Date().toISOString(),
        plugins: {
          "eugeniosegala/mako": { downloads: 20, created: new Date(Date.now() - 5 * day).toISOString() },
          "mubaraknumann/unifideck": { downloads: 10, created: new Date(Date.now() - 40 * day).toISOString() },
        },
      },
    }),
  );
  const app = mock(page);
  await app.getByRole("button", { name: "/deckyhub/discover" }).click();
  await browseAll(page);
  await app.getByRole("button", { name: "Grid", exact: true }).click();
  await app.getByLabel("Sort").selectOption("downloads");
  const card = (name: string) => app.getByRole("heading", { name }).locator("..");
  await expect(card("MAKO Decky").getByText("New project", { exact: true })).toBeVisible();
  await expect(card("Unifideck").getByText("New project", { exact: true })).toHaveCount(0);
  await app.locator(".deckyhub-badge-notice").getByRole("button", { name: "More", exact: true }).click();
  await expect(app.locator(".deckyhub-new-project-legend")).toContainText("created less than 30 days ago");
});

test("A plugin whose code updates itself gets the Self-update signs badge, explained in the legend and Manage", async ({
  page,
}) => {
  await page.route(PLUGIN_STATS_URL, (route) =>
    route.fulfill({
      json: {
        generatedAt: new Date().toISOString(),
        plugins: {
          "eugeniosegala/mako": { downloads: 20, root: true, selfUpdate: "own", selfUpdateSigns: ["main.py:42"] },
          "mubaraknumann/unifideck": { downloads: 10 },
        },
      },
    }),
  );
  const app = mock(page);
  await app.getByRole("button", { name: "/deckyhub/discover" }).click();
  await browseAll(page);
  await app.getByRole("button", { name: "Grid", exact: true }).click();
  await app.getByLabel("Sort").selectOption("downloads");
  const card = (name: string) => app.getByRole("heading", { name }).locator("..");
  await expect(card("MAKO Decky").getByText("Self-update signs", { exact: true })).toBeVisible();
  await expect(card("Unifideck").getByText("Self-update signs", { exact: true })).toHaveCount(0);
  await app.locator(".deckyhub-badge-notice").getByRole("button", { name: "More", exact: true }).click();
  await expect(app.locator(".deckyhub-self-update-legend")).toContainText("No badge doesn't mean it can't");
  await card("MAKO Decky").getByRole("button", { name: "Manage", exact: true }).click();
  await mock(page).getByRole("menuitem", { name: "Manage" }).click();
  await expect(app.locator(".steam-modal .deckyhub-findings")).toContainText("asks to run as root");
  await expect(app.locator(".steam-modal .deckyhub-findings")).toContainText("main.py:42");
});

test("A deprecated plugin gets the badge, with why, where to read it and the replacement in Manage", async ({
  page,
}) => {
  await page.route(PLUGIN_STATS_URL, (route) =>
    route.fulfill({
      json: {
        generatedAt: new Date().toISOString(),
        plugins: {
          "eugeniosegala/mako": {
            downloads: 20,
            deprecated: "registry",
            deprecatedUrl: "https://example.test/why",
            replacedBy: "someone/newer",
          },
          "mubaraknumann/unifideck": { downloads: 10 },
        },
      },
    }),
  );
  const app = mock(page);
  await app.getByRole("button", { name: "/deckyhub/discover" }).click();
  await browseAll(page);
  await app.getByRole("button", { name: "Grid", exact: true }).click();
  await app.getByLabel("Sort").selectOption("downloads");
  const card = (name: string) => app.getByRole("heading", { name }).locator("..");
  await expect(card("MAKO Decky").getByText("Deprecated", { exact: true })).toBeVisible();
  await expect(card("Unifideck").getByText("Deprecated", { exact: true })).toHaveCount(0);
  await app.locator(".deckyhub-badge-notice").getByRole("button", { name: "More", exact: true }).click();
  await expect(app.locator(".deckyhub-deprecated-legend")).toContainText("no badge doesn't mean");
  await card("MAKO Decky").getByRole("button", { name: "Manage", exact: true }).click();
  await mock(page).getByRole("menuitem", { name: "Manage" }).click();
  const note = app.locator(".steam-modal .deckyhub-deprecated-note");
  await expect(note).toContainText("isn't a statement by its author");
  await expect(note).toContainText("https://example.test/why");
  await expect(note).toContainText("someone/newer");
});

test("Registry Channel: Pre-release reads the registry's develop data, says so on Discover, and switches back", async ({
  page,
}) => {
  const stable = {
    generatedAt: new Date().toISOString(),
    plugins: { "eugeniosegala/mako": { downloads: 10, stars: 1, updated: null, root: false } },
  };
  const testing = {
    generatedAt: new Date().toISOString(),
    plugins: {
      "eugeniosegala/mako": {
        downloads: 10,
        stars: 1,
        updated: null,
        root: false,
        warnings: ["hidden-code-test", "obfuscated"],
      },
    },
  };
  const asked: string[] = [];
  await page.route(PLUGIN_STATS_URL, (route) => {
    asked.push("stable");
    return route.fulfill({ json: stable });
  });
  await page.route(PRERELEASE_STATS_URL, (route) => {
    asked.push("prerelease");
    return route.fulfill({ json: testing });
  });
  const { result: before } = await bridgeCall(page, "get_settings");
  try {
    await page.goto("/?bridge=http://127.0.0.1:8643");
    const app = mock(page);
    await app.locator(".qam-content").getByRole("button", { name: "DeckyHub Update", exact: true }).click();
    const channel = app.locator(".steam-modal").getByLabel("Registry Channel");
    await expect(channel).toHaveValue("stable");
    await expect(app.getByText("If they can't be loaded, DeckyHub uses the stable list.")).toBeVisible();
    await channel.selectOption("prerelease");
    await expect.poll(async () => (await bridgeCall(page, "get_settings")).result.registryChannel).toBe("prerelease");

    await page.goto("/?preview=/deckyhub/discover&bridge=http://127.0.0.1:8643");
    await expect(app.locator(".deckyhub-registry-channel")).toHaveText("Pre-release registry");
    await browseAll(page, "MAKO");
    // The stats came from the develop index.
    await expect(
      app.getByRole("heading", { name: "MAKO Decky" }).locator("..").getByText("Hidden code", { exact: true }),
    ).toBeVisible();
    expect(asked).toContain("prerelease");

    // Back on Stable: no badge, main's data.
    await bridgeCall(page, "save_settings", {
      ...(await bridgeCall(page, "get_settings")).result,
      registryChannel: "stable",
    });
    asked.length = 0;
    await page.goto("/?preview=/deckyhub/discover&bridge=http://127.0.0.1:8643");
    await browseAll(page, "MAKO");
    await expect(app.getByRole("heading", { name: "MAKO Decky" })).toBeVisible();
    await expect(app.locator(".deckyhub-registry-channel")).toHaveCount(0);
    expect(asked).not.toContain("prerelease");
  } finally {
    await bridgeCall(page, "save_settings", before);
  }
});

test("Registry Channel: Pre-release falls back to the stable data when develop's is missing", async ({ page }) => {
  await page.route(PLUGIN_STATS_URL, (route) =>
    route.fulfill({
      json: {
        generatedAt: new Date().toISOString(),
        plugins: { "eugeniosegala/mako": { downloads: 4242, stars: 1, updated: null, root: false } },
      },
    }),
  );
  await page.route(PRERELEASE_STATS_URL, (route) => route.fulfill({ status: 404, body: "404: Not Found" }));
  const { result: before } = await bridgeCall(page, "get_settings");
  try {
    await bridgeCall(page, "save_settings", { ...before, registryChannel: "prerelease" });
    await page.goto("/?preview=/deckyhub/discover&bridge=http://127.0.0.1:8643");
    const app = mock(page);
    await browseAll(page, "MAKO");
    await expect(app.getByRole("heading", { name: "MAKO Decky" }).locator("..").getByText("↓ 4.2K")).toBeVisible();
  } finally {
    await bridgeCall(page, "save_settings", before);
  }
});

test("A GitHub rate limit surfaces a friendly message instead of a raw status code", async ({ page }) => {
  const resetInTwoMinutes = Math.floor(Date.now() / 1000) + 120;
  await page.route("https://api.github.com/repos/eugeniosegala/MAKO/releases?per_page=20", (route) =>
    route.fulfill({
      status: 403,
      // GitHub exposes these to browsers via CORS; without this header the
      // mock's cross-origin fetch can't read them and the wait time is lost.
      headers: {
        "x-ratelimit-remaining": "0",
        "x-ratelimit-reset": String(resetInTwoMinutes),
        "access-control-expose-headers": "x-ratelimit-remaining, x-ratelimit-reset",
      },
      json: { message: "API rate limit exceeded" },
    }),
  );
  const app = mock(page);
  await app.getByRole("button", { name: "/deckyhub/discover" }).click();
  await browseAll(page, "MAKO");

  const makoCard = app.getByRole("heading", { name: "MAKO Decky" }).locator("..");
  await expect(makoCard.getByText(/GitHub rate limit reached./)).toBeVisible();
  await expect(makoCard.getByText("GitHub API returned 403", { exact: true })).toBeHidden();

  // Without a token, the limit also raises one header banner (even though
  // several apps hit it) that links straight to the token setting.
  const banner = app.locator(".deckyhub-rate-limit");
  await expect(banner).toHaveCount(1);
  await expect(banner.getByText("GitHub rate limit reached")).toBeVisible();
  await expect(banner.getByText(/Try again in about \d+ min\. Add a GitHub token in Settings/)).toBeVisible();

  // It follows the user to other GitHub-backed screens until dismissed.
  await app.getByRole("button", { name: "/deckyhub/search" }).click();
  await expect(banner).toHaveCount(1);
  await banner.getByRole("button", { name: "Dismiss", exact: true }).click();
  await expect(banner).toHaveCount(0);

  await app.getByRole("button", { name: "/deckyhub/discover" }).click();
  await browseAll(page, "MAKO");
  await expect(banner).toHaveCount(1);
  await banner.getByRole("button", { name: "Open Settings", exact: true }).click();
  await expect(app.getByText("GitHub Token", { exact: true })).toBeVisible();
});

test("DeckyHub adds its own Quick Access tab after Decky's", async ({ page }) => {
  // Off on a fresh install, so turn it on first.
  const { result: saved } = await bridgeCall(page, "get_settings");
  await bridgeCall(page, "save_settings", { ...saved, quickAccessTab: true });
  await page.reload();
  const app = mock(page);
  const tabs = app.getByRole("navigation", { name: "Quick Access tabs" }).getByRole("button");
  await expect(tabs).toHaveCount(2);
  await expect(tabs.first()).toHaveAccessibleName("Decky");
  await tabs.last().click();
  await expect(app.locator(".qam-content .decky-mock-title")).toHaveText("DeckyHub");
  await expect(app.locator(".qam-content").getByRole("button", { name: /^Discover/ })).toBeVisible();
});

test("Settings can hide DeckyHub's Quick Access tab, and it stays hidden after a reload", async ({ page }) => {
  const { result: before } = await bridgeCall(page, "get_settings");
  try {
    await bridgeCall(page, "save_settings", { ...before, quickAccessTab: true });
    await page.goto("/?preview=/deckyhub/settings&bridge=http://127.0.0.1:8643");
    const app = mock(page);
    const toggle = app
      .getByRole("switch", { name: "DeckyHub tab in Quick Access" })
      .or(app.getByLabel("DeckyHub tab in Quick Access"));
    await expect(toggle).toBeChecked();
    await expect(app.getByText("When off, open DeckyHub from Decky's plugin list.")).toBeVisible();
    await toggle.click();
    await expect.poll(async () => (await bridgeCall(page, "get_settings")).result.quickAccessTab).toBe(false);
    const tabs = app.getByRole("navigation", { name: "Quick Access tabs" }).getByRole("button");
    await app.getByRole("button", { name: "Quick Access widget", exact: true }).click();
    // Only Decky's own tab; DeckyHub stays in its plugin list.
    await expect(tabs).toHaveCount(1);
    await expect(app.locator(".qam-content .decky-mock-title")).toHaveText("DeckyHub");

    await page.goto("/?bridge=http://127.0.0.1:8643");
    await expect(tabs).toHaveCount(1);
    await bridgeCall(page, "save_settings", {
      ...(await bridgeCall(page, "get_settings")).result,
      quickAccessTab: true,
    });
    await page.goto("/?bridge=http://127.0.0.1:8643");
    await expect(tabs).toHaveCount(2);
  } finally {
    await bridgeCall(page, "save_settings", before);
  }
});

test("DeckyHub's Quick Access icon shows a dot while a plugin has an update", async ({ page }) => {
  const pluginDir = new URL("../.dev-data/plugins/e2e-mako-dot/", import.meta.url);
  mkdirSync(pluginDir, { recursive: true });
  writeFileSync(
    new URL("plugin.json", pluginDir),
    JSON.stringify({ name: "MAKO - Frame Generation", version: "1.0.0", repository: "eugeniosegala/MAKO" }),
  );
  await mockMakoReleases(page, [makoRelease("plugin-v1.2.3", "d".repeat(64))]);
  try {
    await page.goto("/?bridge=http://127.0.0.1:8643");
    // Checked at startup, before DeckyHub's panel is ever opened.
    const tab = mock(page).getByRole("navigation", { name: "Quick Access tabs" }).getByRole("button").last();
    await expect(tab.locator(".deckyhub-tab-dot")).toBeVisible();
  } finally {
    rmSync(pluginDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("The Quick Access rate-limit banner stacks its buttons and stays inside the panel", async ({ page }) => {
  const app = mock(page);
  await app.getByRole("button", { name: "Rate limit banner", exact: true }).click();
  const banner = app.locator(".qam-content .deckyhub-rate-limit");
  // Steam's buttons don't shrink below their label; side by side they overflowed the panel.
  await app
    .locator("head")
    .evaluate((head) =>
      head.insertAdjacentHTML(
        "beforeend",
        "<style>.deckyhub-rate-limit .steam-button { min-width: 160px; white-space: nowrap; }</style>",
      ),
    );
  const [openSettings, dismiss, panel, box] = await Promise.all([
    banner.getByRole("button", { name: "Open Settings" }).boundingBox(),
    banner.getByRole("button", { name: "Dismiss" }).boundingBox(),
    app.locator(".qam-content").boundingBox(),
    banner.boundingBox(),
  ]);
  expect(dismiss!.y).toBeGreaterThanOrEqual(openSettings!.y + openSettings!.height);
  expect(box!.x + box!.width).toBeLessThanOrEqual(panel!.x + panel!.width);
  expect(await app.locator(".qam-content").evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
    true,
  );
});

test("The rate-limit message suggests adding a GitHub token only when none is configured", async ({ page }) => {
  const resetInTwoMinutes = Math.floor(Date.now() / 1000) + 120;
  await page.route("https://api.github.com/repos/eugeniosegala/MAKO/releases?per_page=20", (route) =>
    route.fulfill({
      status: 403,
      headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(resetInTwoMinutes) },
      json: { message: "API rate limit exceeded" },
    }),
  );

  try {
    const app = mock(page);
    await app.getByRole("button", { name: "/deckyhub/discover" }).click();
    await browseAll(page, "MAKO");
    const makoCard = app.getByRole("heading", { name: "MAKO Decky" }).locator("..");
    await expect(makoCard.getByText(/Add a GitHub token in Settings/)).toBeVisible();

    // A fresh route mount re-primes the token from backend settings (same
    // mechanism proven by the "Saving a GitHub token" test below) — no
    // reload needed. 403 responses are never cached (see hydrate()'s
    // catch block), so this navigation re-fetches for real either way.
    await bridgeCall(page, "save_settings", {
      overwriteExisting: true,
      updateChannel: "stable",
      language: "auto",
      columnsPerRow: 3,
      githubToken: "ghp_already_set",
    });
    await app.getByRole("button", { name: "/deckyhub/settings" }).click();
    await app.getByRole("button", { name: "/deckyhub/discover" }).click();
    await browseAll(page, "MAKO");

    await expect(makoCard.getByText(/GitHub rate limit reached./)).toBeVisible();
    await expect(makoCard.getByText(/Add a GitHub token in Settings/)).toBeHidden();
    await expect(app.locator(".deckyhub-rate-limit")).toHaveCount(0);
  } finally {
    await bridgeCall(page, "save_settings", {
      overwriteExisting: true,
      updateChannel: "stable",
      language: "auto",
      columnsPerRow: 3,
      githubToken: "",
    });
  }
});

test("With a token set, an empty release list is asked again without the token", async ({ page }) => {
  // GitHub sometimes answers [] to authenticated requests for repos that have releases.
  const asked: string[] = [];
  await page.route("https://api.github.com/repos/eugeniosegala/MAKO/releases**", (route) => {
    const authorized = Boolean(route.request().headers().authorization);
    asked.push(authorized ? "token" : "anonymous");
    return route.fulfill({ json: authorized ? [] : [makoRelease("plugin-v1.5.0", "a".repeat(64))] });
  });

  try {
    await bridgeCall(page, "save_settings", {
      overwriteExisting: true,
      updateChannel: "stable",
      language: "auto",
      columnsPerRow: 3,
      githubToken: "ghp_already_set",
    });
    await page.goto("/?preview=/deckyhub/discover&bridge=http://127.0.0.1:8643");
    const makoCard = mock(page).getByRole("heading", { name: "MAKO Decky" }).locator("..");
    await expect(makoCard.getByText("Latest: v1.5.0", { exact: true })).toBeVisible();
    expect(asked).toEqual(["token", "anonymous"]);
  } finally {
    await bridgeCall(page, "save_settings", {
      overwriteExisting: true,
      updateChannel: "stable",
      language: "auto",
      columnsPerRow: 3,
      githubToken: "",
    });
  }
});

test("An empty release list never replaces releases already seen", async ({ page }) => {
  let releases: unknown[] = [makoRelease("plugin-v1.5.0", "a".repeat(64))];
  await page.route("https://api.github.com/repos/eugeniosegala/MAKO/releases**", (route) =>
    route.fulfill({ json: releases }),
  );
  await page.goto("/?preview=/deckyhub/discover&bridge=http://127.0.0.1:8643");
  const app = mock(page);
  const makoCard = app.getByRole("heading", { name: "MAKO Decky" }).locator("..");
  await expect(makoCard.getByText("Latest: v1.5.0", { exact: true })).toBeVisible();

  releases = [];
  const refetched = page.waitForRequest("https://api.github.com/repos/eugeniosegala/MAKO/releases**");
  await app.getByRole("button", { name: "Refresh", exact: true }).click();
  await refetched;
  await expect(makoCard.getByText("Latest: v1.5.0", { exact: true })).toBeVisible();
  await expect(makoCard.getByText("No matching release found.")).toHaveCount(0);
});

test("Settings' GitHub Access says it in a line, with Why? for the rest", async ({ page }) => {
  await page.goto("/?preview=/deckyhub/settings&bridge=http://127.0.0.1:8643");
  await settingsTab(page, "GitHub");
  const app = mock(page);
  await expect(
    app.getByText("Optional: a GitHub token raises the limit from 60 to 5,000 requests an hour."),
  ).toBeVisible();
  await expect(app.getByText(/Without a token, GitHub limits this device/)).toHaveCount(0);
  await app.getByRole("button", { name: "Why?", exact: true }).click();
  await expect(app.getByText(/Without a token, GitHub limits this device/)).toBeVisible();
  await expect(app.locator(".deckyhub-token-link")).toBeVisible();
});

test("Settings loads a GitHub token from a file, for Save to keep", async ({ page }) => {
  const token = "ghp_" + "Tk9z".repeat(9);
  const file = new URL("../.dev-data/home/Downloads/e2e-token.txt", import.meta.url);
  mkdirSync(new URL(".", file), { recursive: true });
  writeFileSync(
    file,
    `my token: ${token}
`,
  );
  // The mock's file picker is a prompt for the path.
  page.on("dialog", (dialog) => void dialog.accept(file.pathname.replace(/^\/(\w:)/, "$1")));
  try {
    await page.goto("/?preview=/deckyhub/settings&bridge=http://127.0.0.1:8643");
    await settingsTab(page, "GitHub");
    const app = mock(page);
    await app.getByRole("button", { name: "Load from file", exact: true }).click();
    await expect(app.getByLabel("GitHub Token")).toHaveValue(token);
    await expect(app.getByRole("button", { name: "Save Settings", exact: true })).toBeEnabled();
  } finally {
    rmSync(file, { force: true });
  }
});

test("Settings' token link opens GitHub's token page", async ({ page, context }) => {
  await context.route("https://github.com/**", (route) => route.fulfill({ body: "tokens page" }));
  await page.goto("/?preview=/deckyhub/settings&bridge=http://127.0.0.1:8643");
  await settingsTab(page, "GitHub");
  const popupPromise = page.waitForEvent("popup");
  await mock(page).getByRole("button", { name: "Why?", exact: true }).click();
  await mock(page).locator(".deckyhub-token-link").click();
  expect((await popupPromise).url()).toBe("https://github.com/settings/tokens");
});

test("Settings' About thanks both plugin catalogs and links to them", async ({ page }) => {
  // Records what Steam's browser would open; real popups made this flaky on CI.
  await page.addInitScript(() => {
    const opened: string[] = [];
    Object.assign(window, { __opened: opened, open: (url: string) => void opened.push(url) });
  });
  await page.goto("/?preview=/deckyhub/settings&bridge=http://127.0.0.1:8643");
  await settingsTab(page, "About");
  const app = mock(page);
  await expect(app.getByText(/found through two community catalogs/)).toBeVisible();
  for (const label of [
    "Decky Plugins Explorer by SafetZahirovic",
    "Decky Extended Plugins by beallio",
    "DeckyHub on GitHub",
    "Decky Loader by SteamDeckHomebrew",
  ]) {
    await app.getByRole("button", { name: label, exact: true }).click();
  }
  await expect
    .poll(() => pluginFrame(page).evaluate(() => (window as unknown as { __opened: string[] }).__opened))
    .toEqual([
      "https://github.com/SafetZahirovic/decky-plugins-explorer",
      "https://github.com/beallio/decky-plugins-extended",
      "https://github.com/mazillka/deckyhub-plugin",
      "https://github.com/SteamDeckHomebrew/decky-loader",
    ]);
});

test("An outdated Decky plugin's card offers Update and hands it to Decky's installer", async ({ page }) => {
  // dev-server.py scans .dev-data/plugins/*/plugin.json as the installed
  // Decky plugins, so seed an old MAKO there for the length of this test.
  const pluginDir = new URL("../.dev-data/plugins/e2e-mako/", import.meta.url);
  mkdirSync(pluginDir, { recursive: true });
  writeFileSync(
    new URL("plugin.json", pluginDir),
    JSON.stringify({ name: "MAKO - Frame Generation", version: "1.0.0", repository: "eugeniosegala/MAKO" }),
  );
  const sha256 = "c".repeat(64);
  const url = "https://github.com/eugeniosegala/MAKO/releases/download/plugin-v1.2.3/mako-decky.zip";
  await mockMakoReleases(page, [makoRelease("plugin-v1.2.3", sha256)]);
  // Stand-in for Decky Loader's own WS bridge: records install requests.
  await recordInstalls(page);

  try {
    await page.goto("/?preview=/deckyhub/updates&bridge=http://127.0.0.1:8643");
    const app = mock(page);
    const makoCard = app.getByRole("heading", { name: "MAKO Decky" }).locator("..");
    await makoCard.getByRole("button", { name: "Update to v1.2.3", exact: true }).click();
    await acceptDisclaimer(page, "Update to v1.2.3");
    // Decky's own dialog takes over, so the page is left.
    await expect(mock(page).locator(".qam-content")).toBeVisible();

    const frame = page.frames().find((candidate) => candidate !== page.mainFrame())!;
    await expect
      .poll(() => frame.evaluate(() => (window as unknown as { __installCalls: unknown[][] }).__installCalls))
      .toEqual([["utilities/install_plugin", localZip(url), "MAKO - Frame Generation", "1.2.3", sha256, 2]]);
  } finally {
    // Retries: on Windows the bridge's plugin scan can briefly lock the folder.
    rmSync(pluginDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

// Every install first shows DeckyHub's no-responsibility disclaimer.
async function acceptDisclaimer(page: Page, label: string) {
  const confirm = mock(page).locator(".steam-modal", { hasText: "Install at your own risk." });
  await confirm.getByRole("button", { name: label, exact: true }).click();
}

test("Menu on an Install button opens the plugin's GitHub page", async ({ page, context }) => {
  await context.route("https://github.com/**", (route) => route.fulfill({ body: "repo page" }));
  await mockMakoReleases(page, [makoRelease("plugin-v1.2.3", "e".repeat(64))]);
  await recordInstalls(page);
  await page.goto("/?preview=/deckyhub/discover&bridge=http://127.0.0.1:8643");
  const app = mock(page);
  const card = app.getByRole("heading", { name: "MAKO Decky" }).locator("..");

  // On the card.
  const install = card.getByRole("button", { name: "Install v1.2.3", exact: true });
  await install.focus();
  await expect(app.locator(".steam-legend")).toContainText("☰ Repository");
  let popupPromise = page.waitForEvent("popup");
  await install.press("m");
  let popup = await popupPromise;
  expect(popup.url()).toBe("https://github.com/eugeniosegala/MAKO");
  await popup.close();

  // In the Manage window, which closes first so the page isn't opened underneath it.
  await browseAll(page, "MAKO");
  await card.getByRole("button", { name: "Manage", exact: true }).click();
  await mock(page).getByRole("menuitem", { name: "Manage" }).click();
  const modalInstall = app
    .locator(".steam-modal")
    .getByRole("button", { name: /^Install/ })
    .first();
  await modalInstall.focus();
  popupPromise = page.waitForEvent("popup");
  await modalInstall.press("m");
  popup = await popupPromise;
  expect(popup.url()).toBe("https://github.com/eugeniosegala/MAKO");
  await expect(app.locator(".steam-modal")).toHaveCount(0);
  // Menu only opens the page; nothing is installed.
  const frame = page.frames().find((candidate) => candidate !== page.mainFrame())!;
  expect(await frame.evaluate(() => (window as unknown as { __installCalls: unknown[][] }).__installCalls)).toEqual([]);
});

test("Y on a card's Install button shows the release notes and the bottom bar names it", async ({ page }) => {
  await mockMakoReleases(page, [{ ...makoRelease("plugin-v1.2.3", "e".repeat(64)), body: "Faster frame pacing." }]);
  await recordInstalls(page);
  await page.goto("/?preview=/deckyhub/discover&bridge=http://127.0.0.1:8643");
  const app = mock(page);
  const install = app
    .getByRole("heading", { name: "MAKO Decky" })
    .locator("..")
    .getByRole("button", { name: "Install v1.2.3", exact: true });
  await install.focus();
  await expect(app.locator(".steam-legend")).toContainText("Ⓨ Release Info");
  await install.press("y");

  const info = app.locator(".steam-modal", { hasText: "MAKO Decky v1.2.3" });
  await expect(info.getByText("Faster frame pacing.")).toBeVisible();
  // Y only shows the notes; nothing is installed.
  const frame = page.frames().find((candidate) => candidate !== page.mainFrame())!;
  expect(await frame.evaluate(() => (window as unknown as { __installCalls: unknown[][] }).__installCalls)).toEqual([]);
});

test("Nothing is installed until the disclaimer is accepted", async ({ page }) => {
  await mockMakoReleases(page, [makoRelease("plugin-v1.2.3", "e".repeat(64))]);
  await recordInstalls(page);
  await page.goto("/?preview=/deckyhub/discover&bridge=http://127.0.0.1:8643");
  const app = mock(page);
  await app
    .getByRole("heading", { name: "MAKO Decky" })
    .locator("..")
    .getByRole("button", { name: "Install v1.2.3", exact: true })
    .click();
  const confirm = app.locator(".steam-modal", { hasText: "isn't responsible for anything" });
  await confirm.getByRole("button", { name: "Cancel", exact: true }).click();

  const frame = page.frames().find((candidate) => candidate !== page.mainFrame())!;
  expect(await frame.evaluate(() => (window as unknown as { __installCalls: unknown[][] }).__installCalls)).toEqual([]);
  await expect(app.getByRole("heading", { name: "MAKO Decky" })).toBeVisible();
});

test("The Manage window offers Install for a Decky plugin that isn't installed yet", async ({ page }) => {
  const sha256 = "d".repeat(64);
  const url = "https://github.com/eugeniosegala/MAKO/releases/download/plugin-v1.2.3/mako-decky.zip";
  await mockMakoReleases(page, [makoRelease("plugin-v1.2.3", sha256)]);
  await recordInstalls(page);
  await page.goto("/?preview=/deckyhub/discover&bridge=http://127.0.0.1:8643");
  const app = mock(page);
  const makoCard = app.getByRole("heading", { name: "MAKO Decky" }).locator("..");
  await makoCard.getByRole("button", { name: "Manage", exact: true }).click();
  await mock(page).getByRole("menuitem", { name: "Manage" }).click();
  const modal = app.locator(".steam-modal");
  // Every version shows as v*.*.*, whatever the tag's prefix.
  await expect(modal.getByLabel("Version").locator("option")).toHaveText(["v1.2.3 (latest)"]);
  await expect(modal.getByRole("button", { name: "Update", exact: true })).toHaveCount(0);
  await modal.getByRole("button", { name: "Install v1.2.3", exact: true }).click();
  await acceptDisclaimer(page, "Install v1.2.3");
  // Decky's own dialog takes over, so the page is left.
  await expect(mock(page).locator(".qam-content")).toBeVisible();

  // A fresh install is named after the registry's first detection name, the
  // plugin's own manifest name, with Decky's INSTALL (0) type.
  const frame = page.frames().find((candidate) => candidate !== page.mainFrame())!;
  await expect
    .poll(() => frame.evaluate(() => (window as unknown as { __installCalls: unknown[][] }).__installCalls))
    .toEqual([["utilities/install_plugin", localZip(url), "MAKO - Frame Generation", "1.2.3", sha256, 0]]);
});

test("Search shows only Decky plugins, under a warning", async ({ page }) => {
  let query = "";
  await page.route("https://api.github.com/search/repositories**", (route) => {
    query = new URL(route.request().url()).searchParams.get("q") ?? "";
    return route.fulfill({ json: { items: [{ full_name: "example/plugin" }, { full_name: "example/awesome-list" }] } });
  });
  await page.route("https://raw.githubusercontent.com/example/awesome-list/HEAD/plugin.json", (route) =>
    route.fulfill({ status: 404, body: "404: Not Found" }),
  );
  await page.goto("/?preview=/deckyhub/search&bridge=http://127.0.0.1:8643");
  const app = mock(page);
  await expect(app.getByText(/Nobody has reviewed them/)).toBeVisible();
  await app.getByLabel("Search GitHub").fill("frame");
  await app.getByRole("button", { name: "Search", exact: true }).click();

  await expect(app.getByRole("heading", { name: "example/plugin" })).toBeVisible();
  await expect(app.getByRole("heading", { name: "example/awesome-list" })).toHaveCount(0);
  expect(query).toBe("frame decky in:name,description,topics,readme fork:true");
});

test("Search looks up a repository named as owner/name", async ({ page }) => {
  await page.route("https://api.github.com/search/repositories**", (route) => route.fulfill({ json: { items: [] } }));
  await page.route("https://api.github.com/repos/example/forked", (route) =>
    route.fulfill({ json: { full_name: "example/forked", fork: true, parent: { full_name: "upstream/forked" } } }),
  );
  await page.route("https://raw.githubusercontent.com/example/forked/HEAD/plugin.json", (route) =>
    route.fulfill({ json: { name: "Forked" } }),
  );
  await page.goto("/?preview=/deckyhub/search&bridge=http://127.0.0.1:8643");
  const app = mock(page);
  await app.getByLabel("Search GitHub").fill("https://github.com/example/forked");
  await app.getByRole("button", { name: "Search", exact: true }).click();

  await expect(app.getByRole("heading", { name: "example/forked" })).toBeVisible();
  await expect(app.getByText("Fork of upstream/forked")).toBeVisible();
});

test("Search says so when a named repository can't be looked up", async ({ page }) => {
  await page.route("https://api.github.com/search/repositories**", (route) => route.fulfill({ json: { items: [] } }));
  await page.route("https://api.github.com/repos/example/limited", (route) =>
    route.fulfill({ status: 403, headers: { "x-ratelimit-remaining": "0" }, json: { message: "rate limit" } }),
  );
  await page.goto("/?preview=/deckyhub/search&bridge=http://127.0.0.1:8643");
  const app = mock(page);
  await app.getByLabel("Search GitHub").fill("example/limited");
  await app.getByRole("button", { name: "Search", exact: true }).click();
  await expect(app.getByText(/rate limit/i).first()).toBeVisible();
});

test("The Manage window says so when the fork can't be checked", async ({ page }) => {
  const pluginDir = new URL("../.dev-data/plugins/e2e-fork-unchecked/", import.meta.url);
  mkdirSync(pluginDir, { recursive: true });
  writeFileSync(
    new URL("plugin.json", pluginDir),
    JSON.stringify({ name: "MAKO - Frame Generation", version: "1.0.0" }),
  );
  writeFileSync(new URL("package.json", pluginDir), JSON.stringify({ repository: "https://github.com/example/mako" }));
  await mockMakoReleases(page, [makoRelease("plugin-v1.2.3", "e".repeat(64))]);
  await page.route("https://api.github.com/repos/example/mako", (route) =>
    route.fulfill({ status: 403, headers: { "x-ratelimit-remaining": "0" }, json: { message: "rate limit" } }),
  );
  try {
    await page.goto("/?preview=/deckyhub/installed&bridge=http://127.0.0.1:8643");
    const app = mock(page);
    await app.getByRole("button", { name: "Manage", exact: true }).click();
    await mock(page).getByRole("menuitem", { name: "Manage" }).click();
    await expect(app.locator(".steam-modal").getByText(/Couldn't check whether example\/mako/)).toBeVisible();
  } finally {
    rmSync(pluginDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("The Manage window offers to track the fork an unmatched installed copy comes from", async ({ page }) => {
  const pluginDir = new URL("../.dev-data/plugins/e2e-declared-fork/", import.meta.url);
  mkdirSync(pluginDir, { recursive: true });
  writeFileSync(
    new URL("plugin.json", pluginDir),
    JSON.stringify({ name: "MAKO - Frame Generation", version: "1.0.0" }),
  );
  writeFileSync(new URL("package.json", pluginDir), JSON.stringify({ repository: "https://github.com/example/mako" }));
  await mockMakoReleases(page, [makoRelease("plugin-v1.2.3", "e".repeat(64))]);
  await page.route("https://api.github.com/repos/example/mako", (route) =>
    route.fulfill({
      json: { full_name: "example/MAKO", fork: true, parent: { full_name: "eugeniosegala/MAKO" } },
    }),
  );
  try {
    await page.goto("/?preview=/deckyhub/installed&bridge=http://127.0.0.1:8643");
    const app = mock(page);
    // The fork has its own card, with the offer on it, and the original no longer counts the copy as installed.
    await expect(app.getByRole("heading", { name: "example/MAKO" })).toBeVisible();
    await expect(app.getByRole("button", { name: "Track this fork" })).toBeVisible();
    await app.getByRole("button", { name: "Manage", exact: true }).click();
    await mock(page).getByRole("menuitem", { name: "Manage" }).click();
    const modal = app.locator(".steam-modal");
    await expect(modal.getByText(/says it comes from example\/MAKO, a fork of eugeniosegala\/MAKO/)).toBeVisible();
    await modal.getByRole("button", { name: "Track this fork" }).click();
    await app.locator(".steam-modal").last().getByRole("button", { name: "Track this fork", exact: true }).click();
    // The installed copy is now listed as the fork's, and only once.
    await expect(app.getByRole("heading", { name: "example/MAKO" })).toBeVisible();
    await expect(app.getByRole("button", { name: "Manage", exact: true })).toHaveCount(1);
  } finally {
    await bridgeCall(page, "remove_custom_repo", "example/MAKO");
    rmSync(pluginDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("Search installs a plugin straight from its GitHub release", async ({ page }) => {
  const sha256 = "e".repeat(64);
  const url = "https://github.com/eugeniosegala/MAKO/releases/download/plugin-v1.2.3/mako-decky.zip";
  await mockMakoReleases(page, [makoRelease("plugin-v1.2.3", sha256)]);
  await page.route("https://api.github.com/search/repositories**", (route) =>
    route.fulfill({
      json: { items: [{ full_name: "eugeniosegala/MAKO", description: "Frame generation", stargazers_count: 1 }] },
    }),
  );
  await recordInstalls(page);
  await page.goto("/?bridge=http://127.0.0.1:8643");
  const app = mock(page);
  await app.locator(".qam-content").getByRole("button", { name: "Search", exact: true }).click();
  await expect(app.getByRole("heading", { name: "Search & Install", exact: true })).toBeVisible();
  await app.getByLabel("Search GitHub").fill("mako");
  await app.getByRole("button", { name: "Search", exact: true }).click();
  // Already in DeckyHub's list: its badge says so and Add is gone; Install still works.
  // Its own card: the live registry can list other plugins with "mako" in their name.
  const card = app.getByRole("heading", { name: "eugeniosegala/MAKO" }).locator("..");
  await expect(card.getByText("In DeckyHub", { exact: true })).toBeVisible();
  await expect(card.getByRole("button", { name: "Add", exact: true })).toHaveCount(0);
  await card.getByRole("button", { name: "Install", exact: true }).click();
  await acceptDisclaimer(page, "Install v1.2.3");

  await expect
    .poll(() => pluginFrame(page).evaluate(() => (window as unknown as { __installCalls: unknown[][] }).__installCalls))
    .toEqual([["utilities/install_plugin", localZip(url), "MAKO - Frame Generation", "1.2.3", sha256, 0]]);
});

test("Search confirms before replacing an installed plugin with unverified identity", async ({ page }) => {
  const pluginDir = new URL("../.dev-data/plugins/e2e-search-unverified/", import.meta.url);
  mkdirSync(pluginDir, { recursive: true });
  writeFileSync(
    new URL("plugin.json", pluginDir),
    JSON.stringify({ name: "MAKO - Frame Generation", version: "1.0.0" }),
  );
  const sha = "e".repeat(64);
  await mockMakoReleases(page, [makoRelease("plugin-v1.2.3", sha)]);
  await page.route("https://api.github.com/search/repositories**", (route) =>
    route.fulfill({ json: { items: [{ full_name: "eugeniosegala/MAKO" }] } }),
  );
  await recordInstalls(page);
  try {
    await page.goto("/?preview=/deckyhub/search&bridge=http://127.0.0.1:8643");
    const app = mock(page);
    await app.getByLabel("Search GitHub").fill("mako");
    await app.getByRole("button", { name: "Search", exact: true }).click();
    const card = app.getByRole("heading", { name: "eugeniosegala/MAKO" }).locator("..");
    await card.getByRole("button", { name: "Install", exact: true }).click();
    const modal = app.locator(".steam-modal");
    await expect(modal.getByText(/couldn't match the installed plugin/)).toContainText("eugeniosegala/MAKO");
    await expect(modal.getByRole("button", { name: "Install anyway", exact: true })).toBeVisible();
    await expect
      .poll(() =>
        pluginFrame(page).evaluate(() => (window as unknown as { __installCalls: unknown[][] }).__installCalls),
      )
      .toEqual([]);
    await modal.getByRole("button", { name: "Install anyway", exact: true }).click();
    await expect
      .poll(() =>
        pluginFrame(page).evaluate(() => (window as unknown as { __installCalls: unknown[][] }).__installCalls),
      )
      .toEqual([
        [
          "utilities/install_plugin",
          localZip(makoRelease("plugin-v1.2.3", sha).assets[0].browser_download_url),
          "MAKO - Frame Generation",
          "1.2.3",
          sha,
          2,
        ],
      ]);
  } finally {
    rmSync(pluginDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("Cancelling a search result's install leaves its repo untracked", async ({ page }) => {
  const repo = "e2e-cancel/plugin";
  await page.route("https://api.github.com/search/repositories**", (route) =>
    route.fulfill({ json: { items: [{ full_name: repo, description: "Test repository", stargazers_count: 1 }] } }),
  );
  await page.route(`https://raw.githubusercontent.com/${repo}/HEAD/plugin.json`, (route) =>
    route.fulfill({ json: { name: "E2E Cancel" } }),
  );
  await page.route(`https://api.github.com/repos/${repo}/releases**`, (route) =>
    route.fulfill({
      json: [
        {
          ...makoRelease("v1.0.0", "e".repeat(64)),
          assets: [
            {
              name: "plugin.zip",
              browser_download_url: `https://github.com/${repo}/releases/download/v1.0.0/plugin.zip`,
              size: 1024,
            },
          ],
        },
      ],
    }),
  );
  await recordInstalls(page);
  await page.goto("/?preview=/deckyhub/search&bridge=http://127.0.0.1:8643");
  const app = mock(page);
  try {
    await app.getByLabel("Search GitHub").fill("plugin");
    await app.getByRole("button", { name: "Search", exact: true }).click();
    const card = app.getByRole("heading", { name: repo }).locator("..");
    await card.getByRole("button", { name: "Install", exact: true }).click();
    await app
      .locator(".steam-modal", { hasText: "Install at your own risk." })
      .getByRole("button", { name: "Cancel", exact: true })
      .click();

    // A fresh search reads the tracked list again, and the repo isn't on it.
    await app.getByRole("button", { name: "Search", exact: true }).click();
    await expect(card.getByRole("button", { name: "Add", exact: true })).toBeEnabled();
    expect((await bridgeCall(page, "get_settings")).result.customRepos).not.toContain(repo);
  } finally {
    await bridgeCall(page, "remove_custom_repo", repo);
  }
});

test("Y and X on a search result's Install show the release notes and download the ZIP", async ({ page }) => {
  await mockMakoReleases(page, [{ ...makoRelease("plugin-v1.2.3", "e".repeat(64)), body: "Faster frame pacing." }]);
  await page.route("https://api.github.com/search/repositories**", (route) =>
    route.fulfill({
      json: { items: [{ full_name: "eugeniosegala/MAKO", description: "Frame generation", stargazers_count: 1 }] },
    }),
  );
  await recordInstalls(page);
  await page.goto("/?preview=/deckyhub/search&bridge=http://127.0.0.1:8643");
  const app = mock(page);
  await app.getByLabel("Search GitHub").fill("mako");
  await app.getByRole("button", { name: "Search", exact: true }).click();
  // Its own card: the live registry can list other plugins with "mako" in their name.
  const card = app.getByRole("heading", { name: "eugeniosegala/MAKO" }).locator("..");
  const install = card.getByRole("button", { name: "Install", exact: true });
  await install.focus();
  await expect(app.locator(".steam-legend")).toContainText("Ⓨ Release Info");
  await expect(app.locator(".steam-legend")).toContainText("Ⓧ Download ZIP");

  await install.press("y");
  await expect(
    app.locator(".steam-modal", { hasText: "MAKO Decky v1.2.3" }).getByText("Faster frame pacing."),
  ).toBeVisible();
  await page.reload();
  await app.getByLabel("Search GitHub").fill("mako");
  await app.getByRole("button", { name: "Search", exact: true }).click();
  await install.press("x");
  await expect(app.locator(".steam-modal", { hasText: "mako-decky.zip" })).toBeVisible();
  // Neither key installs anything.
  expect(
    await pluginFrame(page).evaluate(() => (window as unknown as { __installCalls: unknown[][] }).__installCalls),
  ).toEqual([]);
});

test("Release checks read the registry's release index instead of the GitHub API", async ({ page }) => {
  let apiCalls = 0;
  await page.route("https://api.github.com/repos/eugeniosegala/MAKO/releases**", (route) => {
    apiCalls++;
    return route.fulfill({ json: [makoRelease("plugin-v1.0.0", "a".repeat(64))] });
  });
  await page.route(RELEASE_INDEX_URL, (route) =>
    // A day old still counts: GitHub skips the index job's scheduled runs for hours at a time.
    route.fulfill({
      json: {
        generatedAt: new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString(),
        releases: { "eugeniosegala/mako": [makoRelease("plugin-v7.7.7", "f".repeat(64))] },
      },
    }),
  );
  await page.goto("/?preview=/deckyhub/discover&bridge=http://127.0.0.1:8643");
  const makoCard = mock(page).getByRole("heading", { name: "MAKO Decky" }).locator("..");
  await expect(makoCard.getByRole("button", { name: "Install v7.7.7", exact: true })).toBeVisible();
  expect(apiCalls).toBe(0);
  // Index answers aren't copied into localStorage (they'd fill most of its quota).
  expect(
    await pluginFrame(page).evaluate(() => localStorage.getItem("deckyhub-releases:eugeniosegala/MAKO")),
  ).toBeNull();
});

test("A newer release without the plugin's ZIP is skipped for the last one that has it", async ({ page }) => {
  // The fixture releases are dated early 2026; without this the card gains "No release in a year".
  await page.clock.setFixedTime(new Date("2026-03-01T00:00:00Z"));
  await mockMakoReleases(page, [
    {
      tag_name: "windows-v9.0.0",
      prerelease: false,
      draft: false,
      published_at: "2026-02-01T00:00:00Z",
      html_url: "https://github.com/eugeniosegala/MAKO/releases/tag/windows-v9.0.0",
      assets: [
        {
          name: "mako-windows.exe",
          browser_download_url:
            "https://github.com/eugeniosegala/MAKO/releases/download/windows-v9.0.0/mako-windows.exe",
          size: 1024,
        },
      ],
    },
    makoRelease("plugin-v1.2.3", "a".repeat(64)),
  ]);
  await page.goto("/?preview=/deckyhub/discover&bridge=http://127.0.0.1:8643");
  await browseAll(page, "MAKO");
  const makoCard = mock(page).getByRole("heading", { name: "MAKO Decky" }).locator("..");
  await expect(makoCard.getByRole("button", { name: "Install v1.2.3", exact: true })).toBeVisible();
  await expect(makoCard.getByText(/No release|windows/i)).toHaveCount(0);
});

test("A stale release index is ignored in favour of the GitHub API", async ({ page }) => {
  await mockMakoReleases(page, [makoRelease("plugin-v1.0.0", "a".repeat(64))]);
  await page.route(RELEASE_INDEX_URL, (route) =>
    route.fulfill({
      json: {
        generatedAt: "2026-01-01T00:00:00Z",
        releases: { "eugeniosegala/mako": [makoRelease("plugin-v7.7.7", "f".repeat(64))] },
      },
    }),
  );
  await page.goto("/?preview=/deckyhub/discover&bridge=http://127.0.0.1:8643");
  const makoCard = mock(page).getByRole("heading", { name: "MAKO Decky" }).locator("..");
  await expect(makoCard.getByRole("button", { name: "Install v1.0.0", exact: true })).toBeVisible();
});

test("The download window spins until Decky's own install dialog is up", async ({ page }) => {
  await mockMakoReleases(page, [makoRelease("plugin-v1.2.3", "a".repeat(64))]);
  await recordInstalls(page);
  await page.addInitScript(() => {
    const target = window as unknown as { __holdInstall: Promise<void>; __releaseInstall: () => void };
    target.__holdInstall = new Promise((resolve) => (target.__releaseInstall = resolve));
  });
  await page.goto("/?preview=/deckyhub/discover&bridge=http://127.0.0.1:8643");
  const makoCard = mock(page).getByRole("heading", { name: "MAKO Decky" }).locator("..");
  await makoCard.getByRole("button", { name: "Install v1.2.3", exact: true }).click();
  await acceptDisclaimer(page, "Install v1.2.3");

  const preparing = mock(page).getByText("Preparing install…");
  await expect(preparing).toBeVisible();
  await pluginFrame(page).evaluate(() => (window as unknown as { __releaseInstall: () => void }).__releaseInstall());
  await expect(preparing).toHaveCount(0);
});

test("Discover's card installs the latest release of a Decky plugin that isn't installed yet", async ({ page }) => {
  const sha256 = "a".repeat(64);
  const url = "https://github.com/eugeniosegala/MAKO/releases/download/plugin-v1.2.3/mako-decky.zip";
  await mockMakoReleases(page, [makoRelease("plugin-v1.2.3", sha256)]);
  await recordInstalls(page);
  await page.goto("/?preview=/deckyhub/discover&bridge=http://127.0.0.1:8643");
  const makoCard = mock(page).getByRole("heading", { name: "MAKO Decky" }).locator("..");
  await makoCard.getByRole("button", { name: "Install v1.2.3", exact: true }).click();
  await acceptDisclaimer(page, "Install v1.2.3");
  // Decky's own dialog takes over, so the page is left.
  await expect(mock(page).locator(".qam-content")).toBeVisible();

  const frame = page.frames().find((candidate) => candidate !== page.mainFrame())!;
  await expect
    .poll(() => frame.evaluate(() => (window as unknown as { __installCalls: unknown[][] }).__installCalls))
    .toEqual([["utilities/install_plugin", localZip(url), "MAKO - Frame Generation", "1.2.3", sha256, 0]]);
});

test("A release without a GitHub checksum installs with an empty hash", async ({ page }) => {
  const url = "https://github.com/eugeniosegala/MAKO/releases/download/plugin-v1.2.3/mako-decky.zip";
  const { digest: _, ...asset } = makoRelease("plugin-v1.2.3", "").assets[0];
  await mockMakoReleases(page, [{ ...makoRelease("plugin-v1.2.3", ""), assets: [asset] }]);
  await recordInstalls(page);
  await page.goto("/?preview=/deckyhub/discover&bridge=http://127.0.0.1:8643");
  const makoCard = mock(page).getByRole("heading", { name: "MAKO Decky" }).locator("..");
  await makoCard.getByRole("button", { name: "Install v1.2.3", exact: true }).click();
  await acceptDisclaimer(page, "Install v1.2.3");

  // Decky Loader skips its SHA-256 check when the hash is empty.
  const frame = page.frames().find((candidate) => candidate !== page.mainFrame())!;
  await expect
    .poll(() => frame.evaluate(() => (window as unknown as { __installCalls: unknown[][] }).__installCalls))
    .toEqual([["utilities/install_plugin", localZip(url), "MAKO - Frame Generation", "1.2.3", "", 0]]);
});

test("The Manage window reinstalls or downgrades an installed Decky plugin to the selected version", async ({
  page,
}) => {
  const pluginDir = new URL("../.dev-data/plugins/e2e-mako/", import.meta.url);
  mkdirSync(pluginDir, { recursive: true });
  writeFileSync(
    new URL("plugin.json", pluginDir),
    JSON.stringify({ name: "MAKO - Frame Generation", version: "1.2.3", repository: "eugeniosegala/MAKO" }),
  );
  const sha = "b".repeat(64);
  await mockMakoReleases(page, [makoRelease("plugin-v1.2.3", sha, "02"), makoRelease("plugin-v1.0.0", sha, "01")]);
  await recordInstalls(page);

  try {
    await page.goto("/?preview=/deckyhub/discover&bridge=http://127.0.0.1:8643");
    const app = mock(page);
    const makoCard = app.getByRole("heading", { name: "MAKO Decky" }).locator("..");
    // Absence checks pass on a card whose release hasn't loaded yet, so wait for it first.
    await expect(makoCard.getByText(/^Latest: /)).not.toHaveText("Latest: —");
    await expect(makoCard.getByRole("button", { name: /^Install v/ })).toHaveCount(0);
    // Up to date, so the card offers no Update either.
    await expect(makoCard.getByRole("button", { name: /^Update to v/ })).toHaveCount(0);
    await makoCard.getByRole("button", { name: "Manage", exact: true }).click();
    await mock(page).getByRole("menuitem", { name: "Manage" }).click();
    const modal = app.locator(".steam-modal");
    await expect(modal.getByRole("button", { name: "Reinstall v1.2.3", exact: true })).toBeVisible();

    await modal.getByLabel("Version").selectOption({ label: "v1.0.0" });
    await modal.getByRole("button", { name: "Downgrade to v1.0.0", exact: true }).click();
    await acceptDisclaimer(page, "Downgrade to v1.0.0");

    const frame = page.frames().find((candidate) => candidate !== page.mainFrame())!;
    await expect
      .poll(() => frame.evaluate(() => (window as unknown as { __installCalls: unknown[][] }).__installCalls))
      .toEqual([
        [
          "utilities/install_plugin",
          localZip("https://github.com/eugeniosegala/MAKO/releases/download/plugin-v1.0.0/mako-decky.zip"),
          "MAKO - Frame Generation",
          "1.0.0",
          sha,
          3,
        ],
      ]);
  } finally {
    rmSync(pluginDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("Unifideck updates by uninstalling first and installing fresh, after a warning", async ({ page }) => {
  // Decky's in-place update starts Unifideck mid-install and then stops it,
  // which froze the Deck, so DeckyHub removes it first and installs fresh (0).
  const pluginDir = new URL("../.dev-data/plugins/e2e-unifideck/", import.meta.url);
  mkdirSync(pluginDir, { recursive: true });
  writeFileSync(
    new URL("plugin.json", pluginDir),
    JSON.stringify({ name: "Unifideck", version: "0.7.0", repository: "mubaraknumann/unifideck" }),
  );
  const sha = "f".repeat(64);
  const url = "https://github.com/mubaraknumann/unifideck/releases/download/Release-0.7.6/unifideck.prod.v0.7.6.zip";
  await page.route("https://api.github.com/repos/mubaraknumann/unifideck/releases**", (route) =>
    route.fulfill({
      json: [
        {
          tag_name: "Release-0.7.6",
          prerelease: false,
          draft: false,
          published_at: "2026-10-04T00:00:00Z",
          html_url: "https://github.com/mubaraknumann/unifideck/releases/tag/Release-0.7.6",
          assets: [
            { name: "unifideck.prod.v0.7.6.zip", browser_download_url: url, size: 1024, digest: `sha256:${sha}` },
          ],
        },
      ],
    }),
  );
  await recordInstalls(page);

  try {
    await page.goto("/?preview=/deckyhub/discover&bridge=http://127.0.0.1:8643");
    const app = mock(page);
    // The card's quick Update goes through the same warning as the Manage window's.
    await app
      .getByRole("heading", { name: "Unifideck" })
      .locator("..")
      .getByRole("button", { name: "Update to v0.7.6", exact: true })
      .click();

    const frame = page.frames().find((candidate) => candidate !== page.mainFrame())!;
    const calls = () => frame.evaluate(() => (window as unknown as { __installCalls: unknown[][] }).__installCalls);
    // Nothing reaches Decky until the uninstall-first warning is confirmed.
    const confirm = app.locator(".steam-modal", { hasText: "Update to v0.7.6?" });
    await expect(confirm.getByText("removes the installed version first", { exact: false })).toBeVisible();
    expect(await calls()).toEqual([]);
    await confirm.getByRole("button", { name: "Update to v0.7.6", exact: true }).click();

    await expect.poll(calls).toEqual([
      ["utilities/uninstall_plugin", "Unifideck"],
      ["utilities/install_plugin", localZip(url), "Unifideck", "0.7.6", sha, 0],
    ]);
  } finally {
    rmSync(pluginDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("A release whose ZIP calls itself the installed version isn't an update, whatever its tag says", async ({
  page,
}) => {
  // LocalSend's case: tag v0.45, plugin 0.4.5. The registry's release index reads the
  // ZIP's own version into pluginVersion; the card and Manage window compare with that.
  const pluginDir = new URL("../.dev-data/plugins/e2e-mako-mismatch/", import.meta.url);
  mkdirSync(pluginDir, { recursive: true });
  writeFileSync(
    new URL("plugin.json", pluginDir),
    JSON.stringify({ name: "MAKO - Frame Generation", version: "1.2.3", repository: "eugeniosegala/MAKO" }),
  );
  await mockMakoReleases(page, [{ ...makoRelease("plugin-v1.3.0", "b".repeat(64)), pluginVersion: "1.2.3" }]);

  try {
    await page.goto("/?preview=/deckyhub/discover&bridge=http://127.0.0.1:8643");
    const app = mock(page);
    const makoCard = app.getByRole("heading", { name: "MAKO Decky" }).locator("..");
    await expect(makoCard.getByText("Latest: v1.3.0", { exact: true })).toBeVisible();
    await expect(makoCard.getByRole("button", { name: /^Update to v/ })).toHaveCount(0);
    await makoCard.getByRole("button", { name: "Manage", exact: true }).click();
    await mock(page).getByRole("menuitem", { name: "Manage" }).click();
    const modal = app.locator(".steam-modal");
    await expect(modal.getByRole("button", { name: "Reinstall v1.3.0", exact: true })).toBeVisible();
    await expect(modal.getByLabel("Version")).toContainText("v1.3.0 (installed)");
  } finally {
    rmSync(pluginDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("Skip this version hides one release's update until the user stops skipping it", async ({ page }) => {
  const pluginDir = new URL("../.dev-data/plugins/e2e-mako-skip/", import.meta.url);
  mkdirSync(pluginDir, { recursive: true });
  writeFileSync(
    new URL("plugin.json", pluginDir),
    JSON.stringify({ name: "MAKO - Frame Generation", version: "1.0.0", repository: "eugeniosegala/MAKO" }),
  );
  await mockMakoReleases(page, [makoRelease("plugin-v1.3.0", "b".repeat(64))]);

  try {
    await page.goto("/?preview=/deckyhub/discover&bridge=http://127.0.0.1:8643");
    const app = mock(page);
    const makoCard = app.getByRole("heading", { name: "MAKO Decky" }).locator("..");
    await expect(makoCard.getByRole("button", { name: "Update to v1.3.0", exact: true })).toBeVisible();
    await makoCard.getByRole("button", { name: "Manage", exact: true }).click();
    await mock(page).getByRole("menuitem", { name: "Manage" }).click();
    const modal = app.locator(".steam-modal");
    await modal.getByRole("button", { name: "Skip v1.3.0", exact: true }).click();
    await expect(modal.getByRole("button", { name: "Stop skipping v1.3.0", exact: true })).toBeVisible();
    await expect
      .poll(async () => (await bridgeCall(page, "get_settings")).result.repoSettings["eugeniosegala/MAKO"])
      .toEqual({ channel: "stable", skipVersion: "plugin-v1.3.0" });
    await modal.getByRole("button", { name: "Close", exact: true }).click();
    await expect(makoCard.getByRole("button", { name: /^Update to v/ })).toHaveCount(0);
    await expect(makoCard.getByText("Up To Date", { exact: true })).toBeVisible();

    await makoCard.getByRole("button", { name: "Manage", exact: true }).click();
    await mock(page).getByRole("menuitem", { name: "Manage" }).click();
    await modal.getByRole("button", { name: "Stop skipping v1.3.0", exact: true }).click();
    await modal.getByRole("button", { name: "Close", exact: true }).click();
    await expect(makoCard.getByRole("button", { name: "Update to v1.3.0", exact: true })).toBeVisible();
  } finally {
    await bridgeCall(page, "save_repo_settings", "eugeniosegala/MAKO", { channel: "stable" });
    rmSync(pluginDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("Pin freezes a plugin: no update is offered until it is unpinned", async ({ page }) => {
  const pluginDir = new URL("../.dev-data/plugins/e2e-mako-pin/", import.meta.url);
  mkdirSync(pluginDir, { recursive: true });
  writeFileSync(
    new URL("plugin.json", pluginDir),
    JSON.stringify({ name: "MAKO - Frame Generation", version: "1.0.0", repository: "eugeniosegala/MAKO" }),
  );
  await mockMakoReleases(page, [makoRelease("plugin-v1.3.0", "b".repeat(64))]);

  try {
    await page.goto("/?preview=/deckyhub/discover&bridge=http://127.0.0.1:8643");
    const app = mock(page);
    const makoCard = app.getByRole("heading", { name: "MAKO Decky" }).locator("..");
    await expect(makoCard.getByRole("button", { name: "Update to v1.3.0", exact: true })).toBeVisible();
    await makoCard.getByRole("button", { name: "Manage", exact: true }).click();
    await mock(page).getByRole("menuitem", { name: "Manage" }).click();
    const modal = app.locator(".steam-modal");
    await modal.getByRole("button", { name: "Pin at v1.0.0", exact: true }).click();
    await expect(modal.getByRole("button", { name: "Unpin v1.0.0", exact: true })).toBeVisible();
    await expect
      .poll(async () => (await bridgeCall(page, "get_settings")).result.repoSettings["eugeniosegala/MAKO"])
      .toEqual({ channel: "stable", pinVersion: "1.0.0" });
    await modal.getByRole("button", { name: "Close", exact: true }).click();
    await expect(makoCard.getByRole("button", { name: /^Update to v/ })).toHaveCount(0);
    await expect(makoCard.getByText("Pinned", { exact: true })).toBeVisible();

    await makoCard.getByRole("button", { name: "Manage", exact: true }).click();
    await mock(page).getByRole("menuitem", { name: "Manage" }).click();
    await modal.getByRole("button", { name: "Unpin v1.0.0", exact: true }).click();
    await modal.getByRole("button", { name: "Close", exact: true }).click();
    await expect(makoCard.getByRole("button", { name: "Update to v1.3.0", exact: true })).toBeVisible();
  } finally {
    await bridgeCall(page, "save_repo_settings", "eugeniosegala/MAKO", { channel: "stable" });
    rmSync(pluginDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("A plugin's known issues from the registry are listed in its Manage window, each opening its report", async ({
  page,
}) => {
  // dev-server.py's fixture registry lists one, so no real registry data is needed.
  await page.route("https://api.github.com/repos/example/fixture-app/releases**", (route) =>
    route.fulfill({
      json: [
        {
          tag_name: "v1.0.0",
          prerelease: false,
          draft: false,
          published_at: "2026-01-01T00:00:00Z",
          html_url: "https://github.com/example/fixture-app/releases/tag/v1.0.0",
          assets: [
            {
              name: "fixture.zip",
              browser_download_url: "https://github.com/example/fixture-app/releases/download/v1.0.0/fixture.zip",
              size: 1024,
            },
          ],
        },
      ],
    }),
  );
  try {
    await bridgeCall(page, "add_custom_registry", "https://registry.test/good.json");
    await page.goto("/?preview=/deckyhub/discover&bridge=http://127.0.0.1:8643");
    const app = mock(page);
    await app
      .getByRole("heading", { name: "Fixture App" })
      .locator("..")
      .getByRole("button", { name: "Manage", exact: true })
      .click();
    await mock(page).getByRole("menuitem", { name: "Manage" }).click();
    const modal = app.locator(".steam-modal");
    await expect(modal.getByText("Known issues with this plugin", { exact: true })).toBeVisible();
    await expect(modal.getByRole("button", { name: "Update can stall at 95%", exact: true })).toBeVisible();
  } finally {
    await bridgeCall(page, "remove_custom_registry", "https://registry.test/good.json");
  }
});

test("Update All sends every outdated Decky plugin to Decky's installer in one request, leaving fresh-install ones out", async ({
  page,
}) => {
  const plugins = {
    "e2e-mako": ["MAKO - Frame Generation", "1.0.0", "eugeniosegala/MAKO"],
    "e2e-lsfg": ["Decky Trophy Toasts", "0.1.0", "K1tsune12/decky-trophy-toasts"],
    "e2e-unifideck": ["Unifideck", "0.7.0", "mubaraknumann/unifideck"],
  };
  const dirs = Object.entries(plugins).map(([dir, [name, version, repository]]) => {
    const pluginDir = new URL(`../.dev-data/plugins/${dir}/`, import.meta.url);
    mkdirSync(pluginDir, { recursive: true });
    writeFileSync(new URL("plugin.json", pluginDir), JSON.stringify({ name, version, repository }));
    return pluginDir;
  });
  const sha = "9".repeat(64);
  const releaseOf = (repo: string, tag: string, file: string) => ({
    tag_name: tag,
    prerelease: false,
    draft: false,
    published_at: "2026-10-01T00:00:00Z",
    html_url: `https://github.com/${repo}/releases/tag/${tag}`,
    assets: [
      {
        name: file,
        browser_download_url: `https://github.com/${repo}/releases/download/${tag}/${file}`,
        size: 1024,
        digest: `sha256:${sha}`,
      },
    ],
  });
  await mockMakoReleases(page, [makoRelease("plugin-v1.2.3", sha)]);
  await page.route("https://api.github.com/repos/K1tsune12/decky-trophy-toasts/releases**", (route) =>
    route.fulfill({ json: [releaseOf("K1tsune12/decky-trophy-toasts", "v0.2.0", "decky-trophy-toasts.zip")] }),
  );
  await page.route("https://api.github.com/repos/mubaraknumann/unifideck/releases**", (route) =>
    route.fulfill({ json: [releaseOf("mubaraknumann/unifideck", "Release-0.7.6", "unifideck.zip")] }),
  );
  await recordInstalls(page);

  try {
    await page.goto("/?preview=/deckyhub/updates&bridge=http://127.0.0.1:8643");
    const app = mock(page);
    await expect(app.getByRole("heading", { name: "Unifideck" })).toBeVisible();
    await app.getByRole("button", { name: "Update All (2)", exact: true }).click();
    await acceptDisclaimer(page, "Update All (2)");
    // Decky's own dialog takes over, so the page is left.
    await expect(mock(page).locator(".qam-content")).toBeVisible();

    const frame = page.frames().find((candidate) => candidate !== page.mainFrame())!;
    const calls = () => frame.evaluate(() => (window as unknown as { __installCalls: unknown[][] }).__installCalls);
    await expect.poll(calls).toHaveLength(1);
    const [[route, requests]] = (await calls()) as [
      string,
      { artifact: string; name: string; version: string; install_type: number }[],
    ][];
    expect(route).toBe("utilities/install_plugins");
    expect(
      requests.map(({ artifact, name, version, install_type }) => [name, version, install_type, artifact]).sort(),
    ).toEqual([
      ["Decky Trophy Toasts", "0.2.0", 2, localZip("decky-trophy-toasts.zip")],
      ["MAKO - Frame Generation", "1.2.3", 2, localZip("mako-decky.zip")],
    ]);
  } finally {
    for (const pluginDir of dirs) rmSync(pluginDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("DeckyReloaded gets each plugin's address and source, for one update and for several", async ({ page }) => {
  const source = "https://raw.githubusercontent.com/mazillka/deckyhub-registry/main/registry/apps.json";
  const addressOf = (repo: string, tag: string, file: string) =>
    `https://github.com/${repo}/releases/download/${tag}/${file}`;
  const mako = addressOf("eugeniosegala/MAKO", "plugin-v1.2.3", "mako-decky.zip");
  const toasts = addressOf("K1tsune12/decky-trophy-toasts", "v0.2.0", "decky-trophy-toasts.zip");
  const dirs = (
    [
      ["mako", "MAKO - Frame Generation", "eugeniosegala/MAKO"],
      ["toasts", "Decky Trophy Toasts", "K1tsune12/decky-trophy-toasts"],
    ] as const
  ).map(([id, name, repository]) => {
    const dir = new URL(`../.dev-data/plugins/e2e-reloaded-${id}/`, import.meta.url);
    mkdirSync(dir, { recursive: true });
    writeFileSync(new URL("plugin.json", dir), JSON.stringify({ name, version: "0.1.0", repository }));
    return dir;
  });
  await mockMakoReleases(page, [makoRelease("plugin-v1.2.3", "c".repeat(64))]);
  await page.route("https://api.github.com/repos/K1tsune12/decky-trophy-toasts/releases**", (route) =>
    route.fulfill({
      json: [
        {
          tag_name: "v0.2.0",
          draft: false,
          prerelease: false,
          published_at: "2026-01-01T00:00:00Z",
          html_url: "https://github.com/K1tsune12/decky-trophy-toasts/releases/tag/v0.2.0",
          assets: [{ name: "decky-trophy-toasts.zip", browser_download_url: toasts, size: 1 }],
        },
      ],
    }),
  );
  await recordInstalls(page);
  // What stage_install answers on DeckyReloaded (tests/test_plugin_status.py).
  await page.route(BRIDGE_URL, (route) => {
    const body = route.request().method() === "POST" ? route.request().postDataJSON() : undefined;
    if (body?.route !== "stage_install") return route.continue();
    return route.fulfill({
      json: { ok: true, result: { url: body.args[0].url, source } },
      headers: { "Access-Control-Allow-Origin": "*" },
    });
  });
  const installCalls = () =>
    page
      .frames()
      .find((candidate) => candidate !== page.mainFrame())!
      .evaluate(() => (window as unknown as { __installCalls: unknown[][] }).__installCalls);

  try {
    await page.goto("/?preview=/deckyhub/updates&bridge=http://127.0.0.1:8643");
    const makoCard = mock(page).getByRole("heading", { name: "MAKO Decky" }).locator("..");
    await makoCard.getByRole("button", { name: "Update to v1.2.3", exact: true }).click();
    await acceptDisclaimer(page, "Update to v1.2.3");
    await expect
      .poll(installCalls)
      .toEqual([["utilities/install_plugin", mako, "MAKO - Frame Generation", "1.2.3", "c".repeat(64), 2, source]]);

    await page.goto("/?preview=/deckyhub/updates&bridge=http://127.0.0.1:8643");
    await mock(page).getByRole("button", { name: "Update All (2)", exact: true }).click();
    await acceptDisclaimer(page, "Update All (2)");
    await expect.poll(installCalls).toHaveLength(1);
    const [[route, requests]] = (await installCalls()) as [string, { artifact: string; source?: string }[]][];
    expect(route).toBe("utilities/install_plugins");
    expect(requests.map((request) => [request.artifact, request.source]).sort()).toEqual(
      [
        [mako, source],
        [toasts, source],
      ].sort(),
    );
  } finally {
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("Display Settings can hide the Manage window's buttons", async ({ page }) => {
  await mockMakoReleases(page, [makoRelease("plugin-v1.2.3", "e".repeat(64))]);
  const app = mock(page);
  const openManage = async () => {
    await app.getByRole("button", { name: "/deckyhub/discover" }).click();
    await app
      .getByRole("heading", { name: "MAKO Decky" })
      .locator("..")
      .getByRole("button", { name: "Manage", exact: true })
      .click();
    await mock(page).getByRole("menuitem", { name: "Manage" }).click();
    return app.locator(".steam-modal");
  };

  try {
    // settings.json is shared with any interactive mock session; start clean.
    await bridgeCall(page, "save_settings", {
      overwriteExisting: true,
      updateChannel: "stable",
      language: "auto",
      columnsPerRow: 3,
      githubToken: "",
    });
    let modal = await openManage();
    for (const name of ["Install v1.2.3", "Download ZIP", "Release Page"])
      await expect(modal.getByRole("button", { name, exact: true })).toBeVisible();
    await modal.getByRole("button", { name: "Close", exact: true }).click();

    await app.getByRole("button", { name: "/deckyhub/settings" }).click();
    for (const name of ["Download ZIP", "Install", "Release Page"])
      await app.getByText(`Hide “${name}”`, { exact: true }).click();
    await expect(app.getByLabel("Hide “Release Page”")).toBeChecked();
    // The three clicks save one after another: open Manage only once all of them have reached the backend.
    await expect
      .poll(
        async () =>
          ((await bridgeCall(page, "get_settings")) as { result: { hiddenButtons: string[] } }).result.hiddenButtons
            .length,
      )
      .toBe(3);

    modal = await openManage();
    await expect(modal.getByLabel("Version").locator("option").first()).toBeAttached();
    for (const name of ["Install v1.2.3", "Download ZIP", "Release Page"])
      await expect(modal.getByRole("button", { name, exact: true })).toHaveCount(0);
    await modal.getByRole("button", { name: "Close", exact: true }).click();

    // DeckyHub's own update window honours the same toggles ("Hide Update"
    // covers its Update/Reinstall/Downgrade button).
    await app.getByRole("button", { name: "/deckyhub/settings" }).click();
    await app.getByText("Hide “Update”", { exact: true }).click();
    await expect(app.getByLabel("Hide “Update”")).toBeChecked();
    await app.getByRole("button", { name: "Quick Access widget" }).click();
    await expect(app.locator(".qam-content").getByRole("button", { name: /^Update to v/ })).toHaveCount(0);
    await app.locator(".qam-content").getByRole("button", { name: "DeckyHub Update", exact: true }).click();
    modal = app.locator(".steam-modal");
    await expect(modal.getByLabel("Version").locator("option").first()).toBeAttached();
    await expect(
      modal.getByRole("button", { name: /^(Update to|Reinstall|Downgrade to|Download ZIP|Release Page)/ }),
    ).toHaveCount(0);
  } finally {
    await bridgeCall(page, "save_settings", {
      overwriteExisting: true,
      updateChannel: "stable",
      language: "auto",
      columnsPerRow: 3,
      githubToken: "",
    });
  }
});

for (const uiStyle of ["default", "experimental", "v2"])
  test(`The Installed page disables and enables a plugin through Decky Loader (${uiStyle})`, async ({ page }) => {
    const pluginDir = new URL("../.dev-data/plugins/e2e-mako-switch/", import.meta.url);
    const loaderSettings = new URL("../.dev-data/settings/loader.json", import.meta.url);
    const name = "MAKO - Frame Generation";
    // Decky Loader records the choice in its own settings; the mock's stand-in writes it where the backend reads it.
    const setDisabled = (names: string[]) => writeFileSync(loaderSettings, JSON.stringify({ disabled_plugins: names }));
    mkdirSync(pluginDir, { recursive: true });
    writeFileSync(
      new URL("plugin.json", pluginDir),
      JSON.stringify({ name, version: "1.0.0", repository: "eugeniosegala/MAKO" }),
    );
    await page.addInitScript(() => {
      const calls: unknown[][] = [];
      Object.assign(window, {
        __loaderCalls: calls,
        DeckyBackend: {
          call: async (...args: unknown[]) => void calls.push(args),
          addEventListener() {},
          removeEventListener() {},
        },
      });
    });

    try {
      await bridgeCall(page, "save_settings", { uiStyle });
      await page.goto("/?preview=/deckyhub/installed&bridge=http://127.0.0.1:8643");
      const app = mock(page);
      const button = (label: string) => app.getByRole("button", { name: label, exact: true }).first();
      const frame = page.frames().find((candidate) => candidate !== page.mainFrame())!;
      const calls = () => frame.evaluate(() => (window as unknown as { __loaderCalls: unknown[][] }).__loaderCalls);

      // Both are in the card's "..." menu.
      const item = (label: string) => app.getByRole("menuitem", { name: label, exact: true });
      await button("Manage").click();
      setDisabled([name]);
      await item("Disable").click();
      await expect(app.getByText("Disabled", { exact: true }).first()).toBeVisible();
      await expect(app.getByRole("button", { name: /^Update to v/ })).toHaveCount(0);

      setDisabled([]);
      await button("Manage").click();
      await item("Enable").click();
      await expect(app.getByText("Disabled", { exact: true })).toHaveCount(0);
      await button("Manage").click();
      await expect(item("Disable")).toBeVisible();
      expect(await calls()).toEqual([
        ["utilities/disable_plugin", name],
        ["utilities/enable_plugin", name],
      ]);
    } finally {
      await bridgeCall(page, "save_settings", { uiStyle: "default" });
      rmSync(loaderSettings, { force: true });
      rmSync(pluginDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });

test("The Manage window uninstalls an installed Decky plugin after confirming", async ({ page }) => {
  const pluginDir = new URL("../.dev-data/plugins/e2e-mako-uninstall/", import.meta.url);
  mkdirSync(pluginDir, { recursive: true });
  writeFileSync(
    new URL("plugin.json", pluginDir),
    JSON.stringify({ name: "MAKO - Frame Generation", version: "1.0.0", repository: "eugeniosegala/MAKO" }),
  );
  // Stand-in for Decky Loader's WS bridge: records calls without deleting anything.
  await page.addInitScript(() => {
    const calls: unknown[][] = [];
    Object.assign(window, {
      __loaderCalls: calls,
      DeckyBackend: {
        call: async (...args: unknown[]) => void calls.push(args),
        addEventListener() {},
        removeEventListener() {},
      },
    });
  });

  try {
    await page.goto("/?preview=/deckyhub/discover&bridge=http://127.0.0.1:8643");
    await browseAll(page, "MAKO");
    const app = mock(page);
    await app
      .getByRole("heading", { name: "MAKO Decky" })
      .locator("..")
      .getByRole("button", { name: "Manage", exact: true })
      .click();
    await mock(page).getByRole("menuitem", { name: "Manage" }).click();
    await app.locator(".steam-modal").getByRole("button", { name: "Uninstall", exact: true }).click();

    // Decky Loader deletes without asking, so DeckyHub confirms first.
    const confirm = app.locator(".steam-modal", { hasText: "Uninstall MAKO Decky?" });
    await expect(
      confirm.getByText("This removes the plugin and its settings from this device.", { exact: false }),
    ).toBeVisible();
    const frame = page.frames().find((candidate) => candidate !== page.mainFrame())!;
    const calls = () => frame.evaluate(() => (window as unknown as { __loaderCalls: unknown[][] }).__loaderCalls);
    expect(await calls()).toEqual([]);
    await confirm.getByRole("button", { name: "Uninstall", exact: true }).click();

    await expect.poll(calls).toEqual([["utilities/uninstall_plugin", "MAKO - Frame Generation"]]);
  } finally {
    // Retries: on Windows the bridge's plugin scan can briefly lock the folder.
    rmSync(pluginDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

for (const scans of ["loaded", "unavailable"])
  test(`A card's buttons stay put when its release check ends, with the scan reports ${scans}`, async ({ page }) => {
    let answer = () => {};
    const held = new Promise<void>((resolve) => (answer = resolve));
    await page.route("https://api.github.com/**", async (route) => {
      await held;
      await route.fulfill({ json: [release] });
    });
    if (scans === "loaded") await mockVirusScans(page, {});
    const app = mock(page);
    await app.getByRole("button", { name: "/deckyhub/discover" }).click();
    await browseAll(page, "MAKO");
    const card = app.getByRole("heading", { name: "MAKO Decky" }).locator("..");
    const manage = card.getByRole("button", { name: "Manage", exact: true });
    const top = () => manage.evaluate((button) => button.getBoundingClientRect().top);
    if (scans === "unavailable") await expect(card.getByText("Report unavailable")).toBeVisible();
    await manage.scrollIntoViewIfNeeded();
    const before = await top();
    answer();
    await expect(card.getByText("Install", { exact: true })).toBeVisible();
    if (scans === "loaded") await expect(card.getByText("Not scanned yet")).toBeVisible();
    // A badge may add a few pixels to its line, never another line.
    expect(Math.abs((await top()) - before)).toBeLessThan(15);
  });

for (const uiStyle of ["default", "experimental", "v2"] as const)
  for (const outcome of ["Install", "nothing to install"])
    test(`A press on Manage lands though the release check ends under it (${uiStyle}, ${outcome})`, async ({
      page,
      request,
    }) => {
      let answer = () => {};
      const held = new Promise<void>((resolve) => (answer = resolve));
      await page.route("https://api.github.com/**", async (route) => {
        await held;
        await route.fulfill({ json: outcome === "Install" ? [release] : [] });
      });
      const call = (route: string, ...args: unknown[]) =>
        request.post(BRIDGE_URL, { data: { route, args }, headers: { Origin: "http://127.0.0.1:5183" } });
      const settings = (await (await call("get_settings")).json()).result;
      await call("save_settings", { ...settings, uiStyle });
      try {
        await page.goto("/?preview=/deckyhub/discover&bridge=http://127.0.0.1:8643");
        const app = mock(page);
        // The style is applied after the settings load, and switching it rebuilds the page: let it settle first.
        const styled = { default: "", experimental: ".dh-exp-nav", v2: ".deckyhub-v2-tabs" }[uiStyle];
        if (styled) await expect(app.locator(styled)).toBeVisible();
        if (uiStyle === "default") await browseAll(page, "MAKO");
        else {
          // Their search is always on the page, with no Filters to open first.
          if (uiStyle === "experimental") await app.getByRole("button", { name: /^All plugins/ }).click();
          await app.getByRole("textbox", { name: "Search", exact: true }).fill("MAKO");
        }
        // V2 has one pair of buttons, in the selected plugin's pane; elsewhere each card has its own.
        if (uiStyle === "v2") await app.locator(".deckyhub-v2-row").filter({ hasText: "MAKO Decky" }).click();
        const card =
          uiStyle === "v2"
            ? app.locator(".deckyhub-v2-page")
            : app.getByRole("heading", { name: "MAKO Decky" }).locator("xpath=ancestor::*[.//button][1]");
        const manage = card.getByRole("button", { name: "Manage", exact: true });
        await manage.scrollIntoViewIfNeeded();
        const width = () => card.evaluate((element) => element.getBoundingClientRect().width);
        const before = await width();
        // Nothing the controller could be left on when the check ends without an Install.
        await expect(card.locator('button[aria-disabled="true"]:not([tabindex="-1"])')).toHaveCount(0);
        await manage.hover();
        await page.mouse.down();
        answer();
        if (outcome === "Install") await expect(card.getByRole("button", { name: /^Install v/ })).toBeVisible();
        await expect(card.getByRole("button", { name: "Checking…" })).toHaveCount(0);
        await page.mouse.up();
        await mock(page).getByRole("menuitem", { name: "Manage" }).click();
        await expect(app.locator(".steam-modal")).toBeVisible();
        expect(await width()).toBeCloseTo(before, 0);
      } finally {
        await call("save_settings", settings);
      }
    });

test("Release Page closes the Manage window before opening the page", async ({ page, context }) => {
  await context.route("https://github.com/**", (route) => route.fulfill({ body: "release page" }));
  const app = mock(page);
  await app.getByRole("button", { name: "/deckyhub/discover" }).click();
  await browseAll(page, "MAKO");
  await app
    .getByRole("heading", { name: "MAKO Decky" })
    .locator("..")
    .getByRole("button", { name: "Manage", exact: true })
    .click();
  await mock(page).getByRole("menuitem", { name: "Manage" }).click();
  const popupPromise = page.waitForEvent("popup");
  await app.locator(".steam-modal").getByRole("button", { name: "Release Page", exact: true }).click();

  // Steam's browser would otherwise open underneath the still-open modal.
  expect((await popupPromise).url()).toBe(release.html_url);
  await expect(app.locator(".steam-modal")).toHaveCount(0);
});

test("DeckyHub's pages and cards are true black, and Settings has no OLED switch", async ({ page }) => {
  const app = mock(page);
  const card = app.locator(".deckyhub-card").first();
  await app.getByRole("button", { name: "/deckyhub/settings" }).click();
  await expect
    .poll(() =>
      card.evaluate((el) => getComputedStyle(el).backgroundColor + " " + getComputedStyle(el).backgroundImage),
    )
    .toBe("rgb(0, 0, 0) none");
  await expect(app.getByRole("checkbox", { name: /OLED/ })).toHaveCount(0);
});

test("Compact interface shrinks DeckyHub's buttons and spacing, Default restores them", async ({ page }) => {
  const app = mock(page);
  const minHeight = (locator: ReturnType<typeof app.locator>) =>
    locator.evaluate((el) => getComputedStyle(el).minHeight);
  try {
    await bridgeCall(page, "save_settings", {
      overwriteExisting: true,
      updateChannel: "stable",
      language: "auto",
      columnsPerRow: 3,
      githubToken: "",
    });
    await app.getByRole("button", { name: "/deckyhub/settings" }).click();
    await settingsTab(page, "GitHub");
    const save = app.getByRole("button", { name: "Save Settings", exact: true });
    await expect.poll(() => minHeight(save)).toBe("40px");

    // Interface is on General; the Save button to measure on GitHub Access.
    await settingsTab(page, "General");
    await app.getByLabel("Interface").selectOption({ label: "Compact" });
    await settingsTab(page, "GitHub");
    await expect.poll(() => minHeight(save)).toBe("28px");

    // Modals follow too: they render in the same document as the variables.
    await app.getByRole("button", { name: "/deckyhub/discover" }).click();
    await browseAll(page, "MAKO");
    await app
      .getByRole("heading", { name: "MAKO Decky" })
      .locator("..")
      .getByRole("button", { name: "Manage", exact: true })
      .click();
    await mock(page).getByRole("menuitem", { name: "Manage" }).click();
    const close = app.locator(".steam-modal").getByRole("button", { name: "Close", exact: true });
    await expect.poll(() => minHeight(close)).toBe("28px");
    await close.click();

    await app.getByRole("button", { name: "/deckyhub/settings" }).click();
    await app.getByLabel("Interface").selectOption({ label: "Default" });
    await settingsTab(page, "GitHub");
    await expect.poll(() => minHeight(app.getByRole("button", { name: "Save Settings", exact: true }))).toBe("40px");
  } finally {
    await bridgeCall(page, "save_settings", {
      overwriteExisting: true,
      updateChannel: "stable",
      language: "auto",
      columnsPerRow: 3,
      githubToken: "",
    });
  }
});

test("Settings shows how many GitHub requests are left", async ({ page }) => {
  const resetInTenMinutes = Math.floor(Date.now() / 1000) + 600;
  await page.route("https://api.github.com/rate_limit", (route) =>
    route.fulfill({
      json: {
        resources: {
          core: { limit: 60, remaining: 42, reset: resetInTenMinutes },
          search: { limit: 10, remaining: 10, reset: resetInTenMinutes },
        },
      },
    }),
  );
  const app = mock(page);
  await app.getByRole("button", { name: "/deckyhub/settings" }).click();
  await settingsTab(page, "GitHub");

  await expect(app.locator(".deckyhub-github-quota")).toHaveText(
    /^GitHub requests left: 42 of 60 \(resets in (10|11) min\)$/,
  );
});

test("Discover's Details modal exposes every matching release asset", async ({ page }) => {
  const multiAssetRelease = {
    tag_name: "plugin-v1.2.3",
    prerelease: false,
    draft: false,
    html_url: "https://github.com/eugeniosegala/MAKO/releases/tag/plugin-v1.2.3",
    assets: Array.from({ length: 5 }, (_, index) => ({
      name: `mako-decky-${index + 1}.zip`,
      browser_download_url: `https://github.com/eugeniosegala/MAKO/releases/download/plugin-v1.2.3/mako-decky-${index + 1}.zip`,
      size: 1024,
    })),
  };
  await page.route("https://api.github.com/repos/eugeniosegala/MAKO/releases?per_page=20", (route) =>
    route.fulfill({ json: [multiAssetRelease] }),
  );
  const app = mock(page);
  await app.getByRole("button", { name: "/deckyhub/discover" }).click();
  await browseAll(page, "MAKO");

  const makoCard = app.getByRole("heading", { name: "MAKO Decky" }).locator("..");
  await makoCard.getByRole("button", { name: "Manage", exact: true }).click();
  await mock(page).getByRole("menuitem", { name: "Manage" }).click();

  const modal = app.locator(".steam-modal");
  await expect(modal.getByRole("button", { name: "Download ZIP", exact: true })).toBeVisible();
  await expect(modal.getByRole("button", { name: "mako-decky-5.zip (1 KB)" })).toBeVisible();
});

test("Reopening Details within the cache window doesn't re-fetch its release list", async ({ page }) => {
  let requests = 0;
  const release = {
    tag_name: "plugin-v1.2.3",
    prerelease: false,
    draft: false,
    html_url: "https://github.com/eugeniosegala/MAKO/releases/tag/plugin-v1.2.3",
    assets: [
      {
        name: "mako-decky-1.zip",
        browser_download_url: "https://github.com/eugeniosegala/MAKO/releases/download/plugin-v1.2.3/mako-decky-1.zip",
        size: 1024,
      },
    ],
  };
  await page.route("https://api.github.com/repos/eugeniosegala/MAKO/releases?per_page=20", (route) => {
    requests++;
    return route.fulfill({ json: [release] });
  });
  const app = mock(page);
  await app.getByRole("button", { name: "/deckyhub/discover" }).click();
  await browseAll(page, "MAKO");
  const makoCard = app.getByRole("heading", { name: "MAKO Decky" }).locator("..");

  await makoCard.getByRole("button", { name: "Manage", exact: true }).click();
  await mock(page).getByRole("menuitem", { name: "Manage" }).click();
  await expect(app.locator(".steam-modal").getByRole("button", { name: "Download ZIP", exact: true })).toBeVisible();
  await app.locator(".steam-modal").getByRole("button", { name: "Close", exact: true }).click();

  // The card (hydrate) and the modal (listAppReleases) share fetchReleases()'s
  // per-repo cache, so the whole flow costs one request — and reopening the
  // modal adds none while it's still within CACHE_TTL.
  const requestsAfterFirstOpen = requests;
  expect(requestsAfterFirstOpen).toBe(1);
  await makoCard.getByRole("button", { name: "Manage", exact: true }).click();
  await mock(page).getByRole("menuitem", { name: "Manage" }).click();
  await expect(app.locator(".steam-modal").getByRole("button", { name: "Download ZIP", exact: true })).toBeVisible();

  expect(requests).toBe(requestsAfterFirstOpen);
});

const makoReleases = [
  {
    tag_name: "plugin-v1.3.0",
    published_at: "2026-01-02T00:00:00Z",
    prerelease: false,
    draft: false,
    html_url: "https://github.com/eugeniosegala/MAKO/releases/tag/plugin-v1.3.0",
    assets: [
      {
        name: "mako-decky-1.zip",
        browser_download_url: "https://github.com/eugeniosegala/MAKO/releases/download/plugin-v1.3.0/mako-decky-1.zip",
        size: 2048,
      },
    ],
  },
  {
    tag_name: "plugin-v1.2.3",
    published_at: "2026-01-01T00:00:00Z",
    prerelease: false,
    draft: false,
    html_url: "https://github.com/eugeniosegala/MAKO/releases/tag/plugin-v1.2.3",
    assets: [
      {
        name: "mako-decky-1.zip",
        browser_download_url: "https://github.com/eugeniosegala/MAKO/releases/download/plugin-v1.2.3/mako-decky-1.zip",
        size: 1024,
      },
    ],
  },
  {
    tag_name: "plugin-v1.4.0-beta",
    published_at: "2026-01-03T00:00:00Z",
    prerelease: true,
    draft: false,
    html_url: "https://github.com/eugeniosegala/MAKO/releases/tag/plugin-v1.4.0-beta",
    assets: [
      {
        name: "mako-decky-1.zip",
        browser_download_url:
          "https://github.com/eugeniosegala/MAKO/releases/download/plugin-v1.4.0-beta/mako-decky-1.zip",
        size: 4096,
      },
    ],
  },
];

test("Discover's Details modal lists versions for the selected channel", async ({ page }) => {
  await page.route("https://api.github.com/repos/eugeniosegala/MAKO/releases?per_page=20", (route) =>
    route.fulfill({ json: makoReleases }),
  );
  await page.goto("/?preview=/deckyhub/discover&bridge=http://127.0.0.1:8643");
  const app = mock(page);
  const makoCard = app.getByRole("heading", { name: "MAKO Decky" }).locator("..");
  await makoCard.getByRole("button", { name: "Manage", exact: true }).click();
  await mock(page).getByRole("menuitem", { name: "Manage" }).click();

  // Every card on the page also has its own "Installed: —" line, so scope
  // assertions to the modal itself rather than the whole (iframe) document.
  const modal = app.locator(".steam-modal");
  await expect(modal.getByText("Installed: —", { exact: true })).toBeVisible();
  await expect(modal.getByLabel("Version")).toHaveValue("plugin-v1.3.0");
  await expect(modal.getByRole("button", { name: "Download ZIP", exact: true })).toBeVisible();
  await expect(modal.getByRole("button", { name: "Release Page", exact: true })).toBeVisible();

  await modal.getByLabel("Version").selectOption({ label: "v1.2.3" });
  await expect(modal.getByLabel("Version")).toHaveValue("plugin-v1.2.3");

  await modal.getByRole("button", { name: "Close", exact: true }).click();
  await expect(modal).toBeHidden();
});

test("Discover's Details modal channel picker updates the card's Channel label", async ({ page }) => {
  await page.route("https://api.github.com/repos/eugeniosegala/MAKO/releases?per_page=20", (route) =>
    route.fulfill({ json: makoReleases }),
  );
  await page.goto("/?preview=/deckyhub/discover&bridge=http://127.0.0.1:8643");
  const app = mock(page);
  const makoCard = app.getByRole("heading", { name: "MAKO Decky" }).locator("..");

  // Stable is the default, so the card only names the channel once it's overridden.
  await expect(makoCard.getByText(/^Latest: v/)).toBeVisible();
  await expect(makoCard.getByText(/^Channel: /)).toHaveCount(0);

  try {
    await makoCard.getByRole("button", { name: "Manage", exact: true }).click();
    await mock(page).getByRole("menuitem", { name: "Manage" }).click();
    await app.getByLabel("Update Channel").selectOption({ label: "Pre-releases" });
    await expect(app.getByLabel("Version")).toHaveValue("plugin-v1.4.0-beta");

    await app.getByRole("button", { name: "Close", exact: true }).click();
    await expect(makoCard.getByText("Channel: Pre-release", { exact: true })).toBeVisible();
  } finally {
    // save_repo_settings persists to the real (shared) settings.json via the
    // dev bridge — round-trip it back to the default directly so this test
    // doesn't leave MAKO's channel overridden for later tests/runs.
    await bridgeCall(page, "save_repo_settings", "eugeniosegala/MAKO", { channel: "stable" });
  }
});

test("Discover's card picks the newest pre-release by publish date, not array order", async ({ page }) => {
  // Regression test for the same GitHub list-order bug as the DeckyHub
  // version-picker fix, but for hydrate() — the function driving every
  // card's own "Latest: …" line and update status, not just a picker. The
  // mock deliberately puts the truly-newest pre-release second in the
  // array to reproduce GitHub returning the list out of order.
  const olderBeta = {
    tag_name: "plugin-v1.4.0-beta.1",
    prerelease: true,
    draft: false,
    published_at: "2026-01-01T00:00:00Z",
    html_url: "https://github.com/eugeniosegala/MAKO/releases/tag/plugin-v1.4.0-beta.1",
    assets: [
      {
        name: "mako-decky-1.zip",
        browser_download_url:
          "https://github.com/eugeniosegala/MAKO/releases/download/plugin-v1.4.0-beta.1/mako-decky-1.zip",
        size: 1024,
      },
    ],
  };
  const newerBeta = {
    tag_name: "plugin-v1.4.0-beta.2",
    prerelease: true,
    draft: false,
    published_at: "2026-01-02T00:00:00Z",
    html_url: "https://github.com/eugeniosegala/MAKO/releases/tag/plugin-v1.4.0-beta.2",
    assets: [
      {
        name: "mako-decky-1.zip",
        browser_download_url:
          "https://github.com/eugeniosegala/MAKO/releases/download/plugin-v1.4.0-beta.2/mako-decky-1.zip",
        size: 1024,
      },
    ],
  };
  await page.route("https://api.github.com/repos/eugeniosegala/MAKO/releases?per_page=20", (route) =>
    // Out-of-order on purpose: the newest pre-release (by published_at) isn't array[0].
    route.fulfill({ json: [olderBeta, newerBeta] }),
  );
  await bridgeCall(page, "save_repo_settings", "eugeniosegala/MAKO", { channel: "prerelease" });
  try {
    await page.goto("/?preview=/deckyhub/discover&bridge=http://127.0.0.1:8643");
    const app = mock(page);
    const makoCard = app.getByRole("heading", { name: "MAKO Decky" }).locator("..");
    await expect(makoCard.getByText("Latest: v1.4.0-beta.2", { exact: true })).toBeVisible();
  } finally {
    await bridgeCall(page, "save_repo_settings", "eugeniosegala/MAKO", { channel: "stable" });
  }
});

test("A card on the pre-release channel picks a stable release newer than its pre-releases", async ({ page }) => {
  const beta = makoRelease("plugin-v1.4.0-beta.1", "a".repeat(64), "01");
  await page.route("https://api.github.com/repos/eugeniosegala/MAKO/releases?per_page=20", (route) =>
    route.fulfill({ json: [{ ...beta, prerelease: true }, makoRelease("plugin-v1.4.0", "b".repeat(64), "02")] }),
  );
  await bridgeCall(page, "save_repo_settings", "eugeniosegala/MAKO", { channel: "prerelease" });
  try {
    await page.goto("/?preview=/deckyhub/discover&bridge=http://127.0.0.1:8643");
    const makoCard = mock(page).getByRole("heading", { name: "MAKO Decky" }).locator("..");
    await expect(makoCard.getByText("Latest: v1.4.0", { exact: true })).toBeVisible();
  } finally {
    await bridgeCall(page, "save_repo_settings", "eugeniosegala/MAKO", { channel: "stable" });
  }
});

test("A plugin with only pre-releases offers them on the Stable channel, badged, without a Stable option", async ({
  page,
}) => {
  const beta = makoRelease("plugin-v1.4.0-beta.1", "a".repeat(64), "01");
  await page.route("https://api.github.com/repos/eugeniosegala/MAKO/releases?per_page=20", (route) =>
    route.fulfill({ json: [{ ...beta, prerelease: true }] }),
  );
  await page.goto("/?preview=/deckyhub/discover&bridge=http://127.0.0.1:8643");
  const app = mock(page);
  const makoCard = app.getByRole("heading", { name: "MAKO Decky" }).locator("..");
  await expect(makoCard.getByText("Latest: v1.4.0-beta.1", { exact: true })).toBeVisible();
  await expect(makoCard.getByText("Pre-release only", { exact: true })).toBeVisible();
  await makoCard.getByRole("button", { name: "Manage", exact: true }).click();
  await mock(page).getByRole("menuitem", { name: "Manage" }).click();
  const channel = app.locator(".steam-modal").getByLabel("Update Channel");
  await expect(channel).toHaveValue("prerelease");
  await expect(channel.locator("option")).toHaveText(["Pre-releases"]);
});

test("A newer pre-release of an installed pre-release counts as an update", async ({ page }) => {
  // Regression: only the numeric part used to be compared, so rc.1 → rc.2 was "Up To Date".
  const pluginDir = new URL("../.dev-data/plugins/e2e-mako-rc/", import.meta.url);
  mkdirSync(pluginDir, { recursive: true });
  writeFileSync(
    new URL("plugin.json", pluginDir),
    JSON.stringify({ name: "MAKO - Frame Generation", version: "1.4.0-rc.1", repository: "eugeniosegala/MAKO" }),
  );
  await page.route("https://api.github.com/repos/eugeniosegala/MAKO/releases?per_page=20", (route) =>
    route.fulfill({
      json: [
        {
          tag_name: "plugin-v1.4.0-rc.2",
          prerelease: true,
          draft: false,
          published_at: "2026-01-02T00:00:00Z",
          html_url: "https://github.com/eugeniosegala/MAKO/releases/tag/plugin-v1.4.0-rc.2",
          assets: makoRelease("plugin-v1.4.0-rc.2", "b".repeat(64)).assets,
        },
      ],
    }),
  );
  await bridgeCall(page, "save_repo_settings", "eugeniosegala/MAKO", { channel: "prerelease" });
  try {
    await page.goto("/?preview=/deckyhub/updates&bridge=http://127.0.0.1:8643");
    const makoCard = mock(page).getByRole("heading", { name: "MAKO Decky" }).locator("..");
    await expect(makoCard.getByText("Update Available", { exact: true })).toBeVisible();
  } finally {
    await bridgeCall(page, "save_repo_settings", "eugeniosegala/MAKO", { channel: "stable" });
    rmSync(pluginDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("A failed release check falls back to the cached releases", async ({ page }) => {
  const app = mock(page);
  await app.getByRole("button", { name: "/deckyhub/discover" }).click();
  await browseAll(page, "MAKO");
  // Cards (not the default list's rows) show the latest version.
  await app.getByRole("button", { name: "Grid", exact: true }).click();
  const makoCard = app.getByRole("heading", { name: "MAKO Decky" }).locator("..");
  await expect(makoCard.getByText("Latest: v1.2.3", { exact: true })).toBeVisible();

  await page.route("https://api.github.com/repos/eugeniosegala/MAKO/releases?per_page=20", (route) =>
    route.fulfill({
      status: 403,
      headers: { "x-ratelimit-remaining": "0" },
      json: { message: "API rate limit exceeded" },
    }),
  );
  await app.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect(app.locator(".deckyhub-rate-limit")).toHaveCount(1);
  await expect(makoCard.getByText("Latest: v1.2.3", { exact: true })).toBeVisible();
  await expect(makoCard.getByText(/GitHub rate limit reached/)).toBeHidden();
});

test("Saving a GitHub token in Settings adds it to GitHub API requests", async ({ page }) => {
  let authHeader: string | undefined;
  await page.route("https://api.github.com/**", (route) => {
    authHeader = route.request().headers()["authorization"];
    return route.fulfill({ json: [release] });
  });

  try {
    const app = mock(page);
    await app.getByRole("button", { name: "/deckyhub/settings" }).click();
    await settingsTab(page, "GitHub");
    await app.getByLabel("GitHub Token").fill("ghp_test_token_abc123");
    const saveButton = app.getByRole("button", { name: "Save Settings", exact: true });
    await saveButton.click();
    // The button re-disables only once the save round-trip resolves and
    // settings state updates, so waiting for that avoids racing the
    // navigation below against an in-flight save (see save_repo_settings'
    // channel-reset tests above for the same race under a different route).
    await expect(saveButton).toBeDisabled();

    // /deckyhub/discover mounts a brand-new I18nProvider (one per route, see
    // AGENTS.md), which re-primes the GitHub token from backend settings on
    // mount — same mechanism as its locale refresh — so no reload is needed.
    await app.getByRole("button", { name: "/deckyhub/discover" }).click();
    await expect(app.getByText("Latest: v1.2.3", { exact: true }).first()).toBeVisible();

    expect(authHeader).toBe("Bearer ghp_test_token_abc123");
  } finally {
    await bridgeCall(page, "save_settings", {
      overwriteExisting: true,
      updateChannel: "stable",
      language: "auto",
      columnsPerRow: 3,
      githubToken: "",
    });
  }
});

test("Settings loads a previously saved GitHub token and keeps Save disabled until it changes", async ({ page }) => {
  try {
    await bridgeCall(page, "save_settings", {
      overwriteExisting: true,
      updateChannel: "stable",
      language: "auto",
      columnsPerRow: 3,
      githubToken: "ghp_preexisting_token",
    });

    const app = mock(page);
    await app.getByRole("button", { name: "/deckyhub/settings" }).click();
    await settingsTab(page, "GitHub");
    const tokenField = app.getByLabel("GitHub Token");
    const saveButton = app.getByRole("button", { name: "Save Settings", exact: true });

    await expect(tokenField).toHaveValue("ghp_preexisting_token");
    await expect(saveButton).toBeDisabled();

    await tokenField.fill("ghp_preexisting_token_edited");
    await expect(saveButton).toBeEnabled();
  } finally {
    await bridgeCall(page, "save_settings", {
      overwriteExisting: true,
      updateChannel: "stable",
      language: "auto",
      columnsPerRow: 3,
      githubToken: "",
    });
  }
});

test("Clearing a previously-saved GitHub token removes it from GitHub API requests", async ({ page }) => {
  // "Saving a GitHub token" above already proves the "token set → header
  // sent" half in CI, so this only exercises the other direction, and seeds
  // the starting token via the bridge instead of the Settings UI to keep
  // the step count down. An earlier, heavier version of this test (proving
  // both directions in one test, via full Discover-grid navigation) passed
  // locally every time but hit CI's 30s test timeout twice in a row — this
  // is deliberately the leanest version that still forces a real re-fetch
  // (via "Check for Updates") rather than risking a cache hit that would
  // make the final assertion trivially true regardless of the real fix.
  let authHeader: string | undefined;
  await page.route("https://api.github.com/repos/eugeniosegala/MAKO/releases**", (route) => {
    authHeader = route.request().headers()["authorization"];
    return route.fulfill({ json: [release] });
  });

  try {
    await bridgeCall(page, "save_settings", {
      overwriteExisting: true,
      updateChannel: "stable",
      language: "auto",
      columnsPerRow: 3,
      githubToken: "ghp_temp_token",
    });

    const app = mock(page);
    await app.getByRole("button", { name: "/deckyhub/settings" }).click();
    await settingsTab(page, "GitHub");
    // Wait for the seeded token to load; clearing the field before that
    // leaves nothing to save, and Save stays disabled.
    await expect(app.getByLabel("GitHub Token")).toHaveValue("ghp_temp_token");
    await app.getByLabel("GitHub Token").fill("");
    const saveButton = app.getByRole("button", { name: "Save Settings", exact: true });
    await saveButton.click();
    await expect(saveButton).toBeDisabled();

    await app.getByRole("button", { name: "/deckyhub/discover" }).click();
    await browseAll(page, "MAKO");
    const makoCard = app.getByRole("heading", { name: "MAKO Decky" }).locator("..");
    await makoCard.getByRole("button", { name: "Manage", exact: true }).click();
    await mock(page).getByRole("menuitem", { name: "Manage" }).click();
    const modal = app.locator(".steam-modal");
    await modal.getByRole("button", { name: "Check for Updates", exact: true }).click();
    await expect(modal.getByRole("button", { name: "Download ZIP", exact: true })).toBeVisible();

    expect(authHeader).toBeUndefined();
  } finally {
    await bridgeCall(page, "save_settings", {
      overwriteExisting: true,
      updateChannel: "stable",
      language: "auto",
      columnsPerRow: 3,
      githubToken: "",
    });
  }
});

test("GitHub repository search also sends the saved token", async ({ page }) => {
  let authHeader: string | undefined;
  await page.route("https://api.github.com/search/repositories**", (route) => {
    authHeader = route.request().headers()["authorization"];
    return route.fulfill({ json: { items: [] } });
  });

  try {
    await bridgeCall(page, "save_settings", {
      overwriteExisting: true,
      updateChannel: "stable",
      language: "auto",
      columnsPerRow: 3,
      githubToken: "ghp_search_token",
    });

    const app = mock(page);
    await app.getByRole("button", { name: "/deckyhub/search" }).click();
    await app.getByLabel("Search GitHub").fill("some-repo");
    await app.getByRole("button", { name: "Search", exact: true }).click();

    await expect.poll(() => authHeader).toBe("Bearer ghp_search_token");
  } finally {
    await bridgeCall(page, "save_settings", {
      overwriteExisting: true,
      updateChannel: "stable",
      language: "auto",
      columnsPerRow: 3,
      githubToken: "",
    });
  }
});

test("Arrow keys move focus through Discover", async ({ page }) => {
  await page.goto("/?preview=/deckyhub/discover&bridge=http://127.0.0.1:8643");
  const app = mock(page);
  const refresh = app.getByRole("button", { name: "Refresh", exact: true });

  await refresh.focus();
  await refresh.press("ArrowDown");
  await expect(app.locator(":focus")).not.toHaveText("Refresh");
  await app.locator(":focus").press("ArrowRight");
  await expect(app.locator(":focus")).toBeVisible();
  await app.locator(":focus").press("ArrowLeft");
  await expect(app.locator(":focus")).toBeVisible();
  await app.locator(":focus").press("ArrowUp");
  await expect(app.locator(":focus")).toBeVisible();
});

// Steam scrolls only far enough to show the focused control. Mimic that from
// the bottom of the page, putting the control flush with the top edge: focus
// the first control of each section on screen and list the titles left out of view.
async function titlesHiddenAfterFocus(page: Page) {
  return mock(page)
    .locator("body")
    .evaluate(async (body) => {
      const controlSelector = "button:not(:disabled), input, select, [tabindex]:not([tabindex='-1'])";
      const hidden: string[] = [];
      for (const section of Array.from(body.querySelectorAll(".steam-screen section"))) {
        const title = section.querySelector("h3");
        const control = section.querySelector<HTMLElement>(controlSelector);
        if (!title || !control || !control.getClientRects().length) continue;
        let scroller = control.parentElement;
        while (scroller && getComputedStyle(scroller).overflowY !== "auto") scroller = scroller.parentElement;
        if (!scroller) continue;
        scroller.scrollTop = scroller.scrollHeight;
        control.focus({ preventScroll: true });
        scroller.scrollTop += control.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
        await new Promise((resolve) => setTimeout(resolve, 50));
        const view = scroller.getBoundingClientRect();
        const box = title.getBoundingClientRect();
        if (box.top < view.top || box.bottom > view.bottom) hidden.push(title.textContent ?? "");
      }
      return hidden;
    });
}

// Pairs of controls sitting side by side whose shared Focusable doesn't flow
// left-right: Steam's D-pad can't move between them (the mock's can). An open
// window is checked on its own, since the page behind it can't take focus.
async function sideBySideWithoutRightFlow(page: Page) {
  return mock(page)
    .locator("body")
    .evaluate((body) => {
      const scope = Array.from(body.querySelectorAll(".steam-modal")).pop() ?? body;
      const controls = Array.from(
        scope.querySelectorAll<HTMLElement>("button, input, select, [tabindex]:not([tabindex='-1'])"),
      ).filter(
        (control) => control.getClientRects().length && !control.closest(".preview-nav, .qam-tabs, .steam-tab-bar"),
      );
      const label = (control: HTMLElement) =>
        control.textContent?.trim() || control.getAttribute("aria-label") || control.tagName;
      const problems = new Set<string>();
      for (const left of controls) {
        for (const right of controls) {
          const a = left.getBoundingClientRect(),
            b = right.getBoundingClientRect();
          if (left === right || b.left < a.right || Math.min(a.bottom, b.bottom) <= Math.max(a.top, b.top)) continue;
          let shared = left.parentElement;
          while (shared && !shared.contains(right)) shared = shared.parentElement;
          if (shared?.closest("[data-focusable]")?.getAttribute("data-flow-children") !== "right")
            problems.add(`${label(left)} → ${label(right)}`);
        }
      }
      return [...problems];
    });
}

test("The D-pad moves left and right through every row of the new Discover, list and Search views", async ({
  page,
}) => {
  await page.route("https://api.github.com/search/repositories**", (route) =>
    route.fulfill({
      json: {
        items: Array.from({ length: 7 }, (_, index) => ({
          full_name: `example/repo-${index}`,
          description: "Test repository",
          stargazers_count: index,
        })),
      },
    }),
  );
  const removePlugin = seedPlugin("e2e-mako", "MAKO - Frame Generation", "1.0.0");
  await mockMakoReleases(page, [makoRelease("plugin-v1.2.3", "c".repeat(64))]);
  try {
    await page.goto("/?preview=/deckyhub/discover&bridge=http://127.0.0.1:8643");
    const app = mock(page);
    // Home: category chips and shelves.
    await expect(app.getByRole("heading", { name: "Most popular", exact: true })).toBeVisible();
    expect(await sideBySideWithoutRightFlow(page)).toEqual([]);
    // Browsing: the list (the default), then the grid, then back.
    await browseAll(page);
    await expect(app.locator(".deckyhub-app-row").first()).toBeVisible();
    expect(await sideBySideWithoutRightFlow(page)).toEqual([]);
    await app.getByRole("button", { name: "Grid", exact: true }).click();
    await expect(app.locator(".deckyhub-app-row")).toHaveCount(0);
    expect(await sideBySideWithoutRightFlow(page)).toEqual([]);
    await app.getByRole("button", { name: "List", exact: true }).click();
    // Updates as a list.
    await app.getByRole("button", { name: "/deckyhub/updates" }).click();
    await expect(app.locator(".deckyhub-app-row")).toHaveCount(1);
    expect(await sideBySideWithoutRightFlow(page)).toEqual([]);
    // Search as a list.
    await app.getByRole("button", { name: "/deckyhub/search" }).click();
    await app.getByLabel("Search GitHub").fill("example");
    await app.getByRole("button", { name: "Search", exact: true }).click();
    await expect(app.locator(".deckyhub-search-row")).toHaveCount(7);
    expect(await sideBySideWithoutRightFlow(page)).toEqual([]);
  } finally {
    removePlugin();
  }
});

test("Discover keeps the D-pad focused through its chips and category switches", async ({ page }) => {
  await page.goto("/?preview=/deckyhub/discover&bridge=http://127.0.0.1:8643");
  const app = mock(page);
  const focused = () => pluginFrame(page).evaluate(() => document.activeElement?.textContent?.trim() ?? "");
  // Chips sit in explicit rows (each a left/right row inside a top-to-bottom column), so Down reaches the second row.
  const chips = app.locator(".deckyhub-category-chips");
  await expect(chips.locator('[data-flow-children="right"]').nth(1)).toBeVisible();
  await expect(chips.locator('[data-flow-children="down"]').first()).toBeVisible();

  // Opening a category hands focus to the Back button; going back hands it to the first chip.
  await app.getByRole("button", { name: /^All plugins/ }).click();
  await expect.poll(focused).toContain("Discover");
  await app.locator(".deckyhub-back-button").getByRole("button").click();
  await expect.poll(focused).toMatch(/^All plugins/);

  await app.getByRole("button", { name: /^All plugins/ }).click();
  await app.getByRole("button", { name: "Manage", exact: true }).first().focus();

  // The card holding focus gets a ring; the others don't.
  const rings = () =>
    app
      .locator(".deckyhub-focus-ring")
      .evaluateAll((cards) => cards.map((card) => getComputedStyle(card).outlineWidth));
  await expect.poll(async () => (await rings()).filter((width) => parseFloat(width) > 0).length).toBe(1);
});

test("B goes back from a category to the shelves", async ({ page }) => {
  await page.goto("/?preview=/deckyhub/discover&bridge=http://127.0.0.1:8643");
  const app = mock(page);
  await app.getByRole("button", { name: /^Utilities/ }).click();
  await expect(app.getByRole("heading", { name: "Utilities", exact: true })).toBeVisible();
  // The mock's Escape stands in for B.
  await app.getByRole("button", { name: "Manage", exact: true }).first().press("Escape");
  await expect(app.getByRole("heading", { name: "Most popular", exact: true })).toBeVisible();
});

test("Text stays readable at arm's length: nothing under 12px on the main screens", async ({ page }) => {
  const tooSmall = () =>
    pluginFrame(page).evaluate(() =>
      [...document.querySelectorAll("body *")]
        .filter(
          (element) =>
            !element.closest(".preview-nav, .steam-bottombar, .steam-topbar") &&
            element.getClientRects().length &&
            [...element.childNodes].some((node) => node.nodeType === 3 && node.textContent?.trim()),
        )
        .filter((element) => parseFloat(getComputedStyle(element).fontSize) < 12)
        .map((element) => `${getComputedStyle(element).fontSize} ${element.textContent?.trim().slice(0, 30)}`),
    );
  await page.goto("/?bridge=http://127.0.0.1:8643");
  await expect(mock(page).getByRole("button", { name: "Discover", exact: true })).toBeVisible();
  expect(await tooSmall()).toEqual([]);
  await page.goto("/?preview=/deckyhub/discover&bridge=http://127.0.0.1:8643");
  const app = mock(page);
  await expect(app.getByRole("heading", { name: "Most popular", exact: true })).toBeVisible();
  expect(await tooSmall()).toEqual([]);
  await browseAll(page);
  await expect(app.locator(".deckyhub-app-row").first()).toBeVisible();
  expect(await tooSmall()).toEqual([]);
  await app.getByRole("button", { name: "Grid", exact: true }).click();
  await expect(app.locator(".deckyhub-app-row")).toHaveCount(0);
  expect(await tooSmall()).toEqual([]);
  await page.goto("/?preview=/deckyhub/settings&bridge=http://127.0.0.1:8643");
  await expect(app.getByRole("heading", { name: "Settings", exact: true })).toBeVisible();
  expect(await tooSmall()).toEqual([]);
});

test("With motion allowed, windows pop in and switching views slides the list in", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/?preview=/deckyhub/discover&bridge=http://127.0.0.1:8643");
  const app = mock(page);
  await browseAll(page, "MAKO");
  await app
    .getByRole("heading", { name: "MAKO Decky" })
    .locator("..")
    .getByRole("button", { name: "Manage", exact: true })
    .click();
  await mock(page).getByRole("menuitem", { name: "Manage" }).click();
  await expect
    .poll(() =>
      app.locator(".steam-modal .deckyhub-pop").evaluate((element) => getComputedStyle(element).animationName),
    )
    .toBe("deckyhub-pop");
  await app.locator(".steam-modal").getByRole("button", { name: "Close", exact: true }).click();
  // Switching to the grid animates the list in place (Web Animations), without rebuilding it.
  await app.getByRole("button", { name: "Grid", exact: true }).click();
  await expect.poll(() => pluginFrame(page).evaluate(() => document.getAnimations().length)).toBeGreaterThan(0);
});

test("With motion allowed, sections rise in and the controller's highlight bounces", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/?preview=/deckyhub/settings&bridge=http://127.0.0.1:8643");
  const app = mock(page);
  const animationOf = (element: Element) => getComputedStyle(element).animationName;
  await expect.poll(() => app.locator(".deckyhub-card").first().evaluate(animationOf)).toBe("deckyhub-section");
  // Steam marks the controller's focus with this class; the mock has no Steam to add it.
  const button = app.locator(".deckyhub-motion button").first();
  await button.evaluate((element) => element.classList.add("gpfocus"));
  expect(await button.evaluate(animationOf)).toBe("deckyhub-focus-bounce");
  await page.emulateMedia({ reducedMotion: "reduce" });
  expect(await button.evaluate(animationOf)).toBe("none");
});

// Seeds an installed Decky plugin where dev-server.py scans for them.
function seedPlugin(dir: string, name: string, version: string, repository = "eugeniosegala/MAKO") {
  const pluginDir = new URL(`../.dev-data/plugins/${dir}/`, import.meta.url);
  mkdirSync(pluginDir, { recursive: true });
  writeFileSync(new URL("plugin.json", pluginDir), JSON.stringify({ name, version, repository }));
  // Retries: on Windows the bridge's plugin scan can briefly lock the folder.
  return () => rmSync(pluginDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}

const defaultSettings = {
  overwriteExisting: true,
  updateChannel: "stable",
  language: "auto",
  columnsPerRow: 3,
  githubToken: "",
  density: "default",
  haptics: true,
  navSound: true,
  hiddenButtons: [],
};

test("Moving focus clicks the Deck's trackpads and plays Steam's sound, unless turned off", async ({ page }) => {
  // Steam's controller store (the built-in Deck controller is type 4) and its haptics call.
  await page.addInitScript(() => {
    const ticks: unknown[][] = [];
    const sounds: number[] = [];
    Object.assign(window, {
      __ticks: ticks,
      __sounds: sounds,
      SteamUIStore: { GamepadUIAudio: { PlayNavSound: (type: number) => sounds.push(type) } },
      ControllerStore: {
        GetControllers: () => [
          { eControllerType: 2, nControllerIndex: 0 },
          { eControllerType: 4, nControllerIndex: 3 },
        ],
      },
      SteamClient: { Input: { TriggerHapticPulse: (...args: unknown[]) => ticks.push(args) } },
    });
  });
  await bridgeCall(page, "save_settings", defaultSettings);
  try {
    await page.goto("/?preview=/deckyhub/settings&bridge=http://127.0.0.1:8643");
    const app = mock(page);
    const ticks = () =>
      pluginFrame(page).evaluate(() => (window as unknown as { __ticks: unknown[][] }).__ticks.length);
    const sounds = () => pluginFrame(page).evaluate(() => (window as unknown as { __sounds: number[] }).__sounds);
    const toggle = app.getByLabel("Haptic feedback when navigating");
    const soundToggle = app.getByLabel("Sound when navigating");
    await expect(soundToggle).toBeChecked();
    await expect(toggle).toBeChecked();

    await app.getByLabel("Language").focus();
    await expect.poll(ticks).toBeGreaterThan(0);
    // Both sides of the Deck's controller, not the other pad.
    await page.waitForTimeout(60);
    await toggle.focus();
    expect(
      await pluginFrame(page).evaluate(() => (window as unknown as { __ticks: unknown[][] }).__ticks.slice(-2)),
    ).toEqual([
      [3, 0, 48000, 0],
      [3, 1, 48000, 0],
    ]);
    expect((await sounds()).at(-1)).toBe(24);

    await toggle.click();
    await expect(toggle).not.toBeChecked();
    await page.waitForTimeout(300);
    const before = await ticks();
    await app.getByLabel("Language").focus();
    await page.waitForTimeout(60);
    await toggle.focus();
    expect(await ticks()).toBe(before);

    // The sound has its own switch.
    await soundToggle.click();
    await expect(soundToggle).not.toBeChecked();
    await page.waitForTimeout(300);
    const played = (await sounds()).length;
    await app.getByLabel("Language").focus();
    await page.waitForTimeout(60);
    await toggle.focus();
    expect((await sounds()).length).toBe(played);
  } finally {
    await bridgeCall(page, "save_settings", defaultSettings);
  }
});

test("The Settings tabs can't be scrolled sideways, as Steam's tab slide did on L1 / R1", async ({ page }) => {
  await page.goto("/?preview=/deckyhub/settings&bridge=http://127.0.0.1:8643");
  await expect(mock(page).getByLabel("Language")).toBeVisible();
  const scrolled = await mock(page)
    .locator(".deckyhub-settings-tabs")
    .evaluate((tabs) => {
      // Stands in for the tab sliding in from the right, which Steam then focuses.
      const incoming = document.createElement("button");
      incoming.style.cssText = "display:block;width:10px;height:10px;margin-left:150%";
      tabs.append(incoming);
      incoming.focus();
      tabs.scrollLeft = 300;
      return tabs.scrollLeft;
    });
  expect(scrolled).toBe(0);
});

test("Moving focus up into a card or the page header brings its title into view", async ({ page }) => {
  await page.goto("/?preview=/deckyhub/discover&bridge=http://127.0.0.1:8643");
  await expect(mock(page).getByRole("button", { name: "Manage", exact: true }).nth(3)).toBeVisible();
  expect(await titlesHiddenAfterFocus(page)).toEqual([]);
});

test("Moving focus up through Settings and Repositories brings each section title into view", async ({ page }) => {
  await page.route("https://api.github.com/search/repositories**", (route) =>
    route.fulfill({
      json: {
        items: Array.from({ length: 5 }, (_, index) => ({
          full_name: `example/repo-${index}`,
          description: "Test repository",
          stargazers_count: index,
        })),
      },
    }),
  );
  await page.goto("/?preview=/deckyhub/settings&bridge=http://127.0.0.1:8643");
  const app = mock(page);
  await expect(app.getByLabel("Language")).toBeVisible();
  expect(await titlesHiddenAfterFocus(page)).toEqual([]);

  await app.getByRole("button", { name: "/deckyhub/search" }).click();
  await app.getByLabel("Search GitHub").fill("example");
  await app.getByRole("button", { name: "Search", exact: true }).click();
  await expect(app.getByRole("heading", { name: "example/repo-4" })).toBeVisible();
  expect(await titlesHiddenAfterFocus(page)).toEqual([]);
});

test("Every row of side-by-side controls lets the D-pad move left and right", async ({ page }) => {
  await page.route("https://api.github.com/search/repositories**", (route) =>
    route.fulfill({
      json: {
        items: Array.from({ length: 6 }, (_, index) => ({
          full_name: `example/repo-${index}`,
          description: "Test repository",
          stargazers_count: index,
        })),
      },
    }),
  );
  const app = mock(page);

  // Quick Access panel, with the rate-limit banner's two buttons.
  await expect(app.getByRole("button", { name: "Discover", exact: true })).toBeVisible();
  await app.getByRole("button", { name: "Rate limit banner", exact: true }).click();
  expect(await sideBySideWithoutRightFlow(page)).toEqual([]);

  // Discover: header, search/status row, card grid, and its Manage window.
  await app.getByRole("button", { name: "/deckyhub/discover" }).click();
  await browseAll(page, "MAKO");
  await expect(app.getByRole("button", { name: "Manage", exact: true }).first()).toBeVisible();
  expect(await sideBySideWithoutRightFlow(page)).toEqual([]);
  await app
    .getByRole("heading", { name: "MAKO Decky" })
    .locator("..")
    .getByRole("button", { name: "Manage", exact: true })
    .click();
  await mock(page).getByRole("menuitem", { name: "Manage" }).click();
  await expect(
    app.locator(".steam-modal").getByRole("button", { name: "Check for Updates", exact: true }),
  ).toBeVisible();
  expect(await sideBySideWithoutRightFlow(page)).toEqual([]);
  await app.locator(".steam-modal").getByRole("button", { name: "Close", exact: true }).click();

  // Search: search row, two-column results with Install/Add.
  await app.getByRole("button", { name: "/deckyhub/search" }).click();
  await app.getByLabel("Search GitHub").fill("example");
  await app.getByRole("button", { name: "Search", exact: true }).click();
  await expect(app.getByRole("heading", { name: "example/repo-5" })).toBeVisible();
  expect(await sideBySideWithoutRightFlow(page)).toEqual([]);

  // Repositories: import/export, registries.
  await app.getByRole("button", { name: "/deckyhub/repositories" }).click();
  await expect(app.getByRole("button", { name: "Export", exact: true })).toBeVisible();
  expect(await sideBySideWithoutRightFlow(page)).toEqual([]);

  // Settings.
  await app.getByRole("button", { name: "/deckyhub/settings" }).click();
  await expect(app.getByLabel("Language")).toBeVisible();
  expect(await sideBySideWithoutRightFlow(page)).toEqual([]);

  // DeckyHub's own update window.
  await app.getByRole("button", { name: "Quick Access widget", exact: true }).click();
  await app.locator(".qam-content").getByRole("button", { name: "DeckyHub Update", exact: true }).click();
  await expect(app.locator(".steam-modal").getByRole("button", { name: "Close", exact: true })).toBeVisible();
  expect(await sideBySideWithoutRightFlow(page)).toEqual([]);
});

test("Quick Access lists its pages in order, showing Updates only while there are some", async ({ page }) => {
  const removePlugin = seedPlugin("e2e-mako", "MAKO - Frame Generation", "1.0.0");
  await mockMakoReleases(page, [makoRelease("plugin-v1.2.3", "c".repeat(64))]);
  try {
    await page.goto("/?bridge=http://127.0.0.1:8643");
    const app = mock(page);
    const nav = app.locator(".qam-content").getByRole("button");
    await expect(nav.nth(0).locator("span")).toHaveText("1");
    await expect(nav.nth(0)).toContainText("Updates");
    await expect(nav.nth(1)).toHaveText(/^\s*Discover\d+$/);
    await expect(nav.nth(2)).toHaveText(/^\s*Installed1$/);
    await expect(nav.nth(3)).toHaveText("Search");
    await expect(nav.nth(4)).toHaveText("Settings");
    await nav.nth(2).click();
    await expect(app.getByRole("heading", { name: "Installed", exact: true })).toBeVisible();
    await expect(app.getByRole("heading", { name: "MAKO Decky" })).toBeVisible();
    await expect(app.getByText("Browse", { exact: true })).toHaveCount(0);
  } finally {
    removePlugin();
  }

  await page.reload();
  await expect(mock(page).locator(".qam-content").getByRole("button").first()).toHaveText(/^\s*Discover\d+$/);
  await expect(mock(page).getByRole("button", { name: "Updates", exact: true })).toHaveCount(0);
});

test("Settings keeps each part on its own tab, Repositories included", async ({ page }) => {
  await page.goto("/?preview=/deckyhub/settings&bridge=http://127.0.0.1:8643");
  const app = mock(page);
  await expect(app.getByRole("tab")).toHaveText(["General", "GitHub", "Downloads", "Repositories", "Logs", "About"]);
  await expect(app.getByLabel("Language")).toBeVisible();
  await settingsTab(page, "Repositories");
  await expect(app.getByRole("button", { name: "Export", exact: true })).toBeVisible();
  await expect(app.getByLabel("Language")).toHaveCount(0);
  // R1 ("]" in the mock) moves to the next tab.
  await app.getByRole("tab", { name: "Repositories", exact: true }).press("]");
  await expect(app.getByRole("tab", { name: "Logs", exact: true })).toHaveAttribute("aria-selected", "true");
});

test("Repositories' old page opens Settings on its tab", async ({ page }) => {
  await page.goto("/?preview=/deckyhub/repositories&bridge=http://127.0.0.1:8643");
  await expect(mock(page).getByRole("tab", { name: "Repositories", exact: true })).toHaveAttribute(
    "aria-selected",
    "true",
  );
});

test("The rate-limit banner's Open Settings goes to the GitHub tab", async ({ page }) => {
  await page.goto("/?preview=/deckyhub/discover&bridge=http://127.0.0.1:8643");
  const app = mock(page);
  await app.getByRole("button", { name: "Rate limit banner", exact: true }).click();
  await app.locator(".deckyhub-rate-limit").getByRole("button", { name: "Open Settings", exact: true }).click();
  await expect(app.getByRole("tab", { name: "GitHub", exact: true })).toHaveAttribute("aria-selected", "true");
});

test("An up-to-date Decky plugin's card offers only Manage", async ({ page }) => {
  const removePlugin = seedPlugin("e2e-mako", "MAKO - Frame Generation", "1.2.3");
  await mockMakoReleases(page, [makoRelease("plugin-v1.2.3", "c".repeat(64))]);
  try {
    await page.goto("/?preview=/deckyhub/discover&bridge=http://127.0.0.1:8643");
    const makoCard = mock(page).getByRole("heading", { name: "MAKO Decky" }).locator("..");
    await expect(makoCard.getByText("Up To Date", { exact: true })).toBeVisible();
    await expect(makoCard.getByRole("button")).toHaveText(["Manage"]);
  } finally {
    removePlugin();
  }
});

test("The Manage window's Install button names the version picked in the dropdown", async ({ page }) => {
  await mockMakoReleases(page, [
    makoRelease("plugin-v1.2.3", "a".repeat(64), "02"),
    makoRelease("plugin-v1.2.2", "b".repeat(64), "01"),
  ]);
  await page.goto("/?preview=/deckyhub/discover&bridge=http://127.0.0.1:8643");
  const app = mock(page);
  await app
    .getByRole("heading", { name: "MAKO Decky" })
    .locator("..")
    .getByRole("button", { name: "Manage", exact: true })
    .click();
  await mock(page).getByRole("menuitem", { name: "Manage" }).click();
  const modal = app.locator(".steam-modal");
  await expect(modal.getByRole("button", { name: "Install v1.2.3", exact: true })).toBeVisible();
  await modal.getByLabel("Version").selectOption("plugin-v1.2.2");
  await expect(modal.getByRole("button", { name: "Install v1.2.2", exact: true })).toBeVisible();
  await expect(modal.getByRole("button", { name: "Install v1.2.3", exact: true })).toHaveCount(0);
});

test("Check for Updates and Download ZIP keep the Manage window open", async ({ page }) => {
  await page.goto("/?preview=/deckyhub/discover&bridge=http://127.0.0.1:8643");
  await browseAll(page, "MAKO");
  const app = mock(page);
  await app
    .getByRole("heading", { name: "MAKO Decky" })
    .locator("..")
    .getByRole("button", { name: "Manage", exact: true })
    .click();
  await mock(page).getByRole("menuitem", { name: "Manage" }).click();
  const modal = app.locator(".steam-modal");
  await modal.getByRole("button", { name: "Check for Updates", exact: true }).click();
  await expect(modal.getByRole("button", { name: "Check for Updates", exact: true })).toBeEnabled();
  await expect(modal.getByRole("button", { name: "Close", exact: true })).toBeVisible();
  await modal.getByRole("button", { name: "Download ZIP", exact: true }).click();
  await expect(modal.getByRole("button", { name: "Close", exact: true })).toBeVisible();
  await expect(app.locator(".steam-modal")).toHaveCount(1);
});

test("Updates counts its plugins and Discover lists them first", async ({ page }) => {
  const removePlugin = seedPlugin("e2e-nexus", "Nexus Mods", "1.0.0", "RedRanger14/decky-nexus");
  try {
    await page.goto("/?preview=/deckyhub/updates&bridge=http://127.0.0.1:8643");
    const app = mock(page);
    await expect(app.locator(".deckyhub-update-count")).toHaveText("1");
    await page.goto("/?preview=/deckyhub/discover&bridge=http://127.0.0.1:8643");
    await browseAll(page);
    await expect(mock(page).getByRole("heading", { level: 3 }).first()).toHaveText("Nexus Mods");
  } finally {
    removePlugin();
  }
});

test("The Updates page offers Discover when everything is up to date", async ({ page }) => {
  await page.goto("/?preview=/deckyhub/updates&bridge=http://127.0.0.1:8643");
  const app = mock(page);
  await expect(app.getByRole("heading", { name: "DeckyHub has no updates to offer." })).toBeVisible();
  await app.getByRole("button", { name: "Discover", exact: true }).click();
  await expect(app.getByRole("heading", { name: "Discover", exact: true })).toBeVisible();
});

test("Experimental V2 lists plugins beside the focused one's facts, under one tab bar", async ({ page, request }) => {
  const headers = { Origin: "http://127.0.0.1:5183" };
  const settings = async () =>
    (await (await request.post(BRIDGE_URL, { data: { route: "get_settings", args: [] }, headers })).json()).result;
  const setStyle = async (uiStyle: string) =>
    request.post(BRIDGE_URL, { data: { route: "save_settings", args: [{ ...(await settings()), uiStyle }] }, headers });
  await setStyle("v2");
  try {
    await page.goto("/?preview=/deckyhub/discover&bridge=http://127.0.0.1:8643");
    const app = mock(page);
    // The tab bar, the search field and the list with its detail pane.
    for (const tab of ["Discover", "Updates", "Installed", "Search"])
      await expect(app.getByRole("button", { name: tab }).first()).toBeVisible({ timeout: 60_000 });
    await app.getByLabel("Search", { exact: true }).fill("MAKO");
    const row = app.locator(".deckyhub-v2-row").filter({ hasText: "MAKO Decky" });
    await expect(row).toHaveCount(1, { timeout: 30_000 });
    // The focused plugin's facts and actions sit beside the list: its scan, and Manage.
    const facts = app.locator(".deckyhub-v2-facts");
    await expect(facts).toBeVisible();
    await expect(app.getByRole("button", { name: "Manage", exact: true })).toBeVisible();
    // Nothing installed has an update, so Updates says so and points back to Discover.
    await app.getByRole("button", { name: "Updates", exact: true }).click();
    await expect(app.getByRole("heading", { name: "DeckyHub has no updates to offer." })).toBeVisible({
      timeout: 30_000,
    });
    await app.getByRole("button", { name: "Discover", exact: true }).last().click();
    await expect(app.locator(".deckyhub-v2-row").first()).toBeVisible({ timeout: 30_000 });
  } finally {
    await setStyle("default");
  }
});

test("Experimental V2 keeps its details pane in view, follows the selected row, loads more rows as focus nears the end and handles no results", async ({
  page,
  request,
}) => {
  const headers = { Origin: "http://127.0.0.1:5183" };
  const settings = async () =>
    (await (await request.post(BRIDGE_URL, { data: { route: "get_settings", args: [] }, headers })).json()).result;
  const setStyle = async (uiStyle: string) =>
    request.post(BRIDGE_URL, { data: { route: "save_settings", args: [{ ...(await settings()), uiStyle }] }, headers });
  await setStyle("v2");
  try {
    await page.goto("/?preview=/deckyhub/discover&bridge=http://127.0.0.1:8643");
    const app = mock(page);
    const rows = app.locator(".deckyhub-v2-row");
    await expect(rows.first()).toBeVisible({ timeout: 60_000 });
    // The pane stays beside the list while it scrolls (it used to stay at the top with the first rows).
    const pane = app.locator(".deckyhub-v2-facts").locator("xpath=..");
    await expect(pane).toHaveCSS("position", "sticky");
    // Selecting another row moves the pane to that plugin.
    const second = rows.nth(1);
    const name = (await second.locator("strong").innerText()).trim();
    await second.focus();
    await expect(pane.locator("strong").first()).toHaveText(name);
    // The next batch (30 at a time) loads by itself as focus nears the end of the loaded rows.
    if ((await rows.count()) === 30) {
      await rows.nth(26).focus();
      await expect(rows).toHaveCount(60);
    }
    // No results: the list and the pane both give way to the empty state.
    await app.getByLabel("Search", { exact: true }).fill("zzzz-no-such-plugin-zzzz");
    await expect(rows).toHaveCount(0);
    await expect(app.locator(".deckyhub-v2-facts")).toHaveCount(0);
  } finally {
    await setStyle("default");
  }
});

for (const style of ["default", "experimental"]) {
  test(`${style}: cards name the author and Manage offers more from them`, async ({ page, request }) => {
    const headers = { Origin: "http://127.0.0.1:5183" };
    const settings = async () =>
      (await (await request.post(BRIDGE_URL, { data: { route: "get_settings", args: [] }, headers })).json()).result;
    const setStyle = async (uiStyle: string) =>
      request.post(BRIDGE_URL, {
        data: { route: "save_settings", args: [{ ...(await settings()), uiStyle }] },
        headers,
      });
    await setStyle(style);
    try {
      await page.goto("/?preview=/deckyhub/discover&bridge=http://127.0.0.1:8643");
      const app = mock(page);
      await app.getByRole("button", { name: /^All plugins/ }).click();
      // Every card says who made the plugin.
      await expect(app.getByText(/by \S+ · /).first()).toBeVisible({ timeout: 60_000 });
      const manage = app.getByRole("button", { name: "Manage", exact: true });
      const more = app.locator(".steam-modal").getByRole("button", { name: /^More from .+ \(\d+\)$/ });
      // The first author with several plugins offers More from them in Manage.
      let label = "";
      for (let i = 0; i < 30 && !label; i++) {
        await manage.nth(i).click();
        await mock(page).getByRole("menuitem", { name: "Manage" }).click();
        await expect(app.locator(".steam-modal .deckyhub-details")).toBeVisible();
        if (await more.count()) label = (await more.innerText()).trim();
        else await app.locator(".steam-modal").getByRole("button", { name: "Close", exact: true }).click();
      }
      expect(label).not.toBe("");
      const author = label.replace(/^More from /, "").replace(/ \(\d+\)$/, "");
      await more.click();
      await expect(app.locator(".steam-modal")).toHaveCount(0);
      // Discover is now that author's plugins, found by the search.
      const filters = app.getByRole("button", { name: /^Filters/ });
      if (await filters.count()) await filters.click();
      await expect(app.getByRole("textbox", { name: "Search" })).toHaveValue(`${author}/`);
      await expect(app.getByText(`by ${author} · `).first()).toBeVisible();
    } finally {
      await setStyle("default");
    }
  });
}

test("Experimental V2 shows each plugin's author and lists more from the same author", async ({ page, request }) => {
  const headers = { Origin: "http://127.0.0.1:5183" };
  const settings = async () =>
    (await (await request.post(BRIDGE_URL, { data: { route: "get_settings", args: [] }, headers })).json()).result;
  const setStyle = async (uiStyle: string) =>
    request.post(BRIDGE_URL, { data: { route: "save_settings", args: [{ ...(await settings()), uiStyle }] }, headers });
  await setStyle("v2");
  try {
    await page.goto("/?preview=/deckyhub/discover&bridge=http://127.0.0.1:8643");
    const app = mock(page);
    const rows = app.locator(".deckyhub-v2-row");
    await expect(rows.first()).toBeVisible({ timeout: 60_000 });
    // Every row says who made the plugin.
    await expect(rows.first().locator("small")).toContainText(/^by \S+ · /);
    // The first author with several plugins offers More from them.
    const more = app.getByRole("button", { name: /^More from .+ \(\d+\)$/ });
    for (let i = 0; i < 40 && !(await more.count()); i++) await rows.nth(i).focus();
    await expect(more).toBeVisible();
    const label = (await more.innerText()).trim();
    const author = label.replace(/^More from /, "").replace(/ \(\d+\)$/, "");
    const count = Number(label.match(/\((\d+)\)$/)![1]);
    await more.click();
    // The search is now that author, and every row left is theirs.
    await expect(app.getByLabel("Search", { exact: true })).toHaveValue(`${author}/`);
    await expect(rows).toHaveCount(count);
    for (const small of await rows.locator("small").allInnerTexts()) expect(small).toContain(`by ${author} · `);
  } finally {
    await setStyle("default");
  }
});

test("Experimental V2 shows the disclaimer and the badge notice side by side on its pages, with no info button", async ({
  page,
  request,
}) => {
  const headers = { Origin: "http://127.0.0.1:5183" };
  const settings = async () =>
    (await (await request.post(BRIDGE_URL, { data: { route: "get_settings", args: [] }, headers })).json()).result;
  const setStyle = async (uiStyle: string) =>
    request.post(BRIDGE_URL, { data: { route: "save_settings", args: [{ ...(await settings()), uiStyle }] }, headers });
  await setStyle("v2");
  try {
    await page.goto("/?preview=/deckyhub/discover&bridge=http://127.0.0.1:8643");
    const app = mock(page);
    const disclaimer = app.locator(".deckyhub-disclaimer");
    const badges = app.locator(".deckyhub-badge-notice");
    await expect(disclaimer).toBeVisible({ timeout: 60_000 });
    await expect(badges).toBeVisible();
    // Side by side: the same row.
    const [left, right] = await Promise.all([disclaimer.boundingBox(), badges.boundingBox()]);
    expect(Math.abs(left!.y - right!.y)).toBeLessThan(40);
    expect(right!.x).toBeGreaterThan(left!.x);
    // The tab bar has no info button: the notices are on the page.
    await expect(app.locator(".deckyhub-v2-tabs").getByRole("button", { name: /badges/ })).toHaveCount(0);
    // More opens the legend inside the page, without breaking the list below.
    await badges.getByRole("button", { name: "More", exact: true }).click();
    await expect(badges.getByText("Runs as root", { exact: false }).first()).toBeVisible();
    await expect(app.locator(".deckyhub-v2-row").first()).toBeVisible();
  } finally {
    await setStyle("default");
  }
});

test("Experimental V2 shows Settings as a section list and a pane under its tab bar", async ({ page, request }) => {
  const headers = { Origin: "http://127.0.0.1:5183" };
  const settings = async () =>
    (await (await request.post(BRIDGE_URL, { data: { route: "get_settings", args: [] }, headers })).json()).result;
  const setStyle = async (uiStyle: string) =>
    request.post(BRIDGE_URL, { data: { route: "save_settings", args: [{ ...(await settings()), uiStyle }] }, headers });
  await setStyle("v2");
  try {
    await page.goto("/?preview=/deckyhub/settings&bridge=http://127.0.0.1:8643");
    const app = mock(page);
    // Settings is the fifth tab, active, with the sections listed and the first one's controls beside them.
    for (const tab of ["Discover", "Updates", "Installed", "Search", "Settings"])
      await expect(app.getByRole("button", { name: tab }).first()).toBeVisible({ timeout: 60_000 });
    const sections = app.locator(".deckyhub-v2-section");
    await expect(sections).toHaveCount(6);
    await expect(app.locator(".deckyhub-settings-general")).toBeVisible();
    // Choosing a section swaps the pane's content.
    await sections.last().click();
    await expect(app.locator(".deckyhub-settings-about")).toBeVisible();
    await expect(app.locator(".deckyhub-settings-general")).toHaveCount(0);
    // The other tabs still work from here.
    await app.getByRole("button", { name: "Discover", exact: true }).first().click();
    await expect(app.locator(".deckyhub-v2-row").first()).toBeVisible({ timeout: 30_000 });
  } finally {
    await setStyle("default");
  }
});

test("In the Experimental style the Updates tab's Discover button switches to the Discover tab", async ({
  page,
  request,
}) => {
  const headers = { Origin: "http://127.0.0.1:5183" };
  const settings = async () =>
    (await (await request.post(BRIDGE_URL, { data: { route: "get_settings", args: [] }, headers })).json()).result;
  const setStyle = async (uiStyle: string) =>
    request.post(BRIDGE_URL, { data: { route: "save_settings", args: [{ ...(await settings()), uiStyle }] }, headers });
  await setStyle("experimental");
  try {
    await page.goto("/?preview=/deckyhub/updates&bridge=http://127.0.0.1:8643");
    const app = mock(page);
    // The route stays on Updates, so the button can't navigate: it has to switch the tab it sits in.
    await app.getByRole("button", { name: "Discover", exact: true }).last().click();
    await expect(app.locator(".dh-exp-nav .is-active")).toContainText("Discover");
    await app.getByRole("button", { name: "Updates", exact: true }).click();
    await app.getByRole("button", { name: "Discover", exact: true }).last().click();
    await expect(app.locator(".dh-exp-nav .is-active")).toContainText("Discover");
  } finally {
    await setStyle("default");
  }
});

test("A card says Installing… while Decky installs, then a notice says it's done", async ({ page }) => {
  await recordInstalls(page);
  await mockMakoReleases(page, [makoRelease("plugin-v1.2.3", "a".repeat(64))]);
  await page.goto("/?preview=/deckyhub/discover&bridge=http://127.0.0.1:8643");
  const app = mock(page);
  const card = () => app.getByRole("heading", { name: "MAKO Decky" }).locator("..");
  const install = card().getByRole("button", { name: "Install v1.2.3", exact: true });
  await install.click();
  await acceptDisclaimer(page, "Install v1.2.3");
  await expect(app.locator(".qam-content")).toBeVisible();

  // Decky's start event, not the confirmation, marks it installing; another plugin's doesn't.
  await emit(page, "loader/plugin_download_start", "Some Other Plugin");
  await app.getByRole("button", { name: "/deckyhub/discover" }).click();
  await expect(card().getByText("Installing…", { exact: true })).toHaveCount(0);
  await emit(page, "loader/plugin_download_start", "MAKO - Frame Generation");
  // The status pill and the button both say so, and the button can't be pressed again.
  await expect(card().getByText("Installing…", { exact: true })).toHaveCount(2);
  await expect(card().getByRole("button", { name: "Installing…", exact: true })).toBeDisabled();

  await emit(page, "loader/plugin_download_finish", "MAKO - Frame Generation");
  await expect(app.getByText("MAKO - Frame Generation v1.2.3 installed.")).toBeVisible();
  await expect(card().getByText("Installing…", { exact: true })).toHaveCount(0);
  await expect(install).toBeEnabled();
});

test("A stalled Decky install warns once its progress goes quiet, a finished one doesn't", async ({ page }) => {
  await recordInstalls(page);
  await page.clock.install();
  await mockMakoReleases(page, [makoRelease("plugin-v1.2.3", "a".repeat(64))]);
  await page.goto("/?preview=/deckyhub/discover&bridge=http://127.0.0.1:8643");
  const app = mock(page);
  const stalled = app.getByText(
    "Decky couldn't finish installing MAKO - Frame Generation: Reload Decky and try again.",
  );
  const installCalls = () =>
    pluginFrame(page).evaluate(
      () =>
        (window as unknown as { __installCalls: unknown[][] }).__installCalls.filter(
          ([route]) => route === "utilities/install_plugin",
        ).length,
    );
  const install = async () => {
    const before = await installCalls();
    await app.getByRole("button", { name: "/deckyhub/discover" }).click();
    await app
      .getByRole("heading", { name: "MAKO Decky" })
      .locator("..")
      .getByRole("button", { name: "Install v1.2.3", exact: true })
      .click();
    await acceptDisclaimer(page, "Install v1.2.3");
    await expect(app.locator(".qam-content")).toBeVisible();
    // Decky's events only count once DeckyHub listens, which it starts just before asking Decky to install.
    await expect.poll(installCalls).toBe(before + 1);
  };

  await install();
  await emit(page, "loader/plugin_download_start", "MAKO - Frame Generation");
  await emit(page, "loader/plugin_download_finish", "MAKO - Frame Generation");
  await page.clock.fastForward(60_000);
  await expect(stalled).toHaveCount(0);

  await install();
  await emit(page, "loader/plugin_download_start", "MAKO - Frame Generation");
  await page.clock.fastForward(46_000);
  await expect(stalled).toBeVisible();
});

test("DeckyHub asks Decky to load its new version when Decky doesn't reload it after an update", async ({ page }) => {
  await recordInstalls(page);
  await page.clock.install();
  await mockDeckyHubReleases(page, [deckyHubRelease("v9.9.9", { sha: "b" })]);
  await page.goto("/?bridge=http://127.0.0.1:8643");
  const app = mock(page);
  await app.locator(".qam-content").getByRole("button", { name: "Update to v9.9.9", exact: true }).click();

  const imports = () => pluginFrame(page).evaluate(() => (window as unknown as { __imports: string[] }).__imports);
  // Decky can only finish an install it has been handed, after the ZIP is staged.
  await expect
    .poll(() =>
      pluginFrame(page).evaluate(() => (window as unknown as { __installCalls: unknown[][] }).__installCalls.length),
    )
    .toBe(1);
  await emit(page, "loader/plugin_download_finish", "DeckyHub");
  // Decky gets its own 15 s to reload DeckyHub first.
  await page.clock.fastForward(10_000);
  expect(await imports()).toEqual([]);
  await page.clock.fastForward(6_000);
  await expect.poll(imports).toEqual(["DeckyHub"]);
});

test("A failed download shows its reason in the download window", async ({ page }) => {
  const app = mock(page);
  await app.getByRole("button", { name: "Download failed modal", exact: true }).click();
  const modal = app.locator(".steam-modal");
  await expect(modal.getByText("DeckyHub download failed", { exact: true })).toBeVisible();
  await expect(modal.getByText("HTTP Error 404: Not Found", { exact: true })).toBeVisible();
  await modal.getByRole("button", { name: "OK", exact: true }).click();
  await expect(app.locator(".steam-modal")).toHaveCount(0);
});

test("Discover builds its list a batch at a time, adding more near the end", async ({ page }) => {
  await page.goto("/?preview=/deckyhub/discover&bridge=http://127.0.0.1:8643");
  const app = mock(page);
  // The list is the default view.
  await browseAll(page);
  const total = (await bridgeCall(page, "get_apps")).result.apps.length;
  const rows = app.locator(".deckyhub-app-row");
  // The first 30, then 30 more each time the end of the list comes into view. A few batches are enough to show it:
  // the registry is the live one (1000+ plugins), and scrolling through all of it takes minutes.
  await expect(rows).toHaveCount(Math.min(30, total));
  for (let batch = 2; batch <= 5 && 30 * (batch - 1) < total; batch++) {
    await rows.last().scrollIntoViewIfNeeded();
    await expect(rows).toHaveCount(Math.min(30 * batch, total));
  }
  // However long the list, there are no pages.
  await expect(app.getByRole("button", { name: "Next", exact: true })).toHaveCount(0);
});

test("Search and Updates open as lists, switch to the grid too, and remember it", async ({ page }) => {
  await page.route("https://api.github.com/search/repositories**", (route) =>
    route.fulfill({
      json: {
        items: Array.from({ length: 7 }, (_, index) => ({
          full_name: `example/repo-${index}`,
          description: "Test repository",
          stargazers_count: index,
        })),
      },
    }),
  );
  const removePlugin = seedPlugin("e2e-mako", "MAKO - Frame Generation", "1.0.0");
  await mockMakoReleases(page, [makoRelease("plugin-v1.2.3", "c".repeat(64))]);
  try {
    // Search: all seven, as a list (the default) and as a grid.
    await page.goto("/?preview=/deckyhub/search&bridge=http://127.0.0.1:8643");
    const app = mock(page);
    await app.getByLabel("Search GitHub").fill("example");
    await app.getByRole("button", { name: "Search", exact: true }).click();
    await expect(app.locator(".deckyhub-search-row")).toHaveCount(7);
    await expect(
      app
        .getByRole("heading", { name: "example/repo-6" })
        .locator("..")
        .getByRole("button", { name: "Install", exact: true }),
    ).toBeVisible();
    await app.getByRole("button", { name: "Grid", exact: true }).click();
    await expect(app.locator(".deckyhub-search-row")).toHaveCount(0);
    await expect(app.getByRole("heading", { name: "example/repo-6" })).toBeVisible();

    // Updates opens in the grid chosen on Search, and switches back to the list.
    await app.getByRole("button", { name: "/deckyhub/updates" }).click();
    await expect(app.locator(".deckyhub-app-row")).toHaveCount(0);
    await expect(
      app
        .getByRole("heading", { name: "MAKO Decky" })
        .locator("..")
        .getByRole("button", { name: "Update to v1.2.3", exact: true }),
    ).toBeVisible();
    await app.getByRole("button", { name: "List", exact: true }).click();
    await expect(app.locator(".deckyhub-app-row")).toHaveCount(1);
  } finally {
    removePlugin();
  }
});

test("A repository added from search shows on Discover until it's removed", async ({ page }) => {
  const repo = "e2e-add/plugin";
  await page.route("https://api.github.com/search/repositories**", (route) =>
    route.fulfill({ json: { items: [{ full_name: repo, description: "Test repository", stargazers_count: 1 }] } }),
  );
  await page.goto("/?preview=/deckyhub/search&bridge=http://127.0.0.1:8643");
  const app = mock(page);
  try {
    await app.getByLabel("Search GitHub").fill("plugin");
    await app.getByRole("button", { name: "Search", exact: true }).click();
    await app
      .getByRole("heading", { name: repo })
      .locator("..")
      .getByRole("button", { name: "Add", exact: true })
      .click();
    await expect(
      app.getByRole("heading", { name: repo }).locator("..").getByText("In DeckyHub", { exact: true }),
    ).toBeVisible();
    await expect(
      app.getByRole("heading", { name: repo }).locator("..").getByRole("button", { name: "Add", exact: true }),
    ).toHaveCount(0);
    await app.getByRole("button", { name: "/deckyhub/repositories" }).click();
    await expect(app.getByRole("button", { name: `Remove ${repo}`, exact: true })).toBeVisible();

    await app.getByRole("button", { name: "/deckyhub/discover" }).click();
    await browseAll(page, repo);
    await expect(app.getByRole("heading", { name: repo })).toBeVisible();

    await app.getByRole("button", { name: "/deckyhub/repositories" }).click();
    await app.getByRole("button", { name: `Remove ${repo}`, exact: true }).click();
    await app.locator(".steam-modal").getByRole("button", { name: "Remove", exact: true }).click();
    await expect(app.getByRole("button", { name: `Remove ${repo}`, exact: true })).toHaveCount(0);

    await app.getByRole("button", { name: "/deckyhub/discover" }).click();
    await browseAll(page, "MAKO");
    await expect(app.getByRole("heading", { name: "MAKO Decky" })).toBeVisible();
    await expect(app.getByRole("heading", { name: repo })).toHaveCount(0);
  } finally {
    await bridgeCall(page, "remove_custom_repo", repo);
  }
});

test("Switching the language updates Settings and the Quick Access panel", async ({ page }) => {
  await bridgeCall(page, "save_settings", defaultSettings);
  try {
    await page.goto("/?preview=/deckyhub/settings&bridge=http://127.0.0.1:8643");
    const app = mock(page);
    await app.getByLabel("Language").selectOption("ru");
    await expect(app.getByLabel("Язык")).toBeVisible();
    await app.getByRole("button", { name: "Quick Access widget", exact: true }).click();
    await expect(app.locator(".qam-content").getByRole("button", { name: "Настройки", exact: true })).toBeVisible();

    await app.getByRole("button", { name: "/deckyhub/settings" }).click();
    await app.getByLabel("Язык").selectOption("auto");
    await expect(app.getByLabel("Language")).toBeVisible();
  } finally {
    await bridgeCall(page, "save_settings", defaultSettings);
  }
});

test("Newer languages are offered, saved and shown", async ({ page }) => {
  await bridgeCall(page, "save_settings", defaultSettings);
  try {
    await page.goto("/?preview=/deckyhub/settings&bridge=http://127.0.0.1:8643");
    const app = mock(page);
    for (const [code, label] of [
      ["ko", "언어"],
      ["pt", "Idioma"],
      ["it", "Lingua"],
      ["pl", "Język"],
      ["tr", "Dil"],
      ["nl", "Taal"],
      ["cs", "Jazyk"],
      ["pt-PT", "Idioma"],
      ["zh-TW", "語言"],
    ]) {
      await app
        .getByRole("combobox")
        .filter({ has: page.locator("option[value='auto']") })
        .selectOption(code);
      await expect(app.getByLabel(label)).toBeVisible();
      // The backend keeps the choice rather than falling back to auto-detect.
      expect((await bridgeCall(page, "get_settings")).result.language).toBe(code);
    }
  } finally {
    await bridgeCall(page, "save_settings", defaultSettings);
  }
});

test("Switching DeckyHub's channel in its update window doesn't toast, and the panel button follows it", async ({
  page,
}) => {
  await mockDeckyHubReleases(page, [
    deckyHubRelease("v9.9.9-rc.1", { sha: "e", prerelease: true, publishedAt: "2026-01-02T00:00:00Z" }),
    deckyHubRelease("v0.9.0", { sha: "e", publishedAt: "2026-01-01T00:00:00Z" }),
  ]);
  await bridgeCall(page, "save_settings", defaultSettings);
  const toasts: string[] = [];
  page.on("console", (message) => message.text().startsWith("[decky-mock toast]") && toasts.push(message.text()));
  try {
    await page.goto("/?bridge=http://127.0.0.1:8643");
    const app = mock(page);
    const panel = app.locator(".qam-content");
    await panel.getByRole("button", { name: "DeckyHub Update", exact: true }).click();
    const modal = app.locator(".steam-modal");
    await modal.getByLabel("Update Channel").selectOption("prerelease");
    await expect(modal.getByRole("button", { name: "Update to v9.9.9-rc.1", exact: true })).toBeVisible();
    await modal.getByRole("button", { name: "Check for Updates", exact: true }).click();
    await expect(modal.getByRole("button", { name: "Check for Updates", exact: true })).toBeEnabled();
    await modal.getByRole("button", { name: "Close", exact: true }).click();

    await expect(panel.getByRole("button", { name: "Update to v9.9.9-rc.1", exact: true })).toBeVisible();
    await expect(panel.getByText("DeckyHub update v9.9.9-rc.1 is available.")).toBeVisible();
    expect(toasts.filter((text) => /DeckyHub update .* is available/.test(text))).toEqual([]);
  } finally {
    await bridgeCall(page, "save_settings", defaultSettings);
  }
});

test("Custom registries: add, reject, refresh and remove", async ({ page }) => {
  // dev-server.py serves https://registry.test/<name> from fixtures, no network.
  const toasts: string[] = [];
  page.on("console", (message) => message.text().startsWith("[decky-mock toast]") && toasts.push(message.text()));
  const lastToast = () => expect.poll(() => toasts.at(-1) ?? "");
  await page.goto("/?preview=/deckyhub/repositories&bridge=http://127.0.0.1:8643");
  const app = mock(page);
  const add = app.getByRole("button", { name: "Add registry", exact: true });
  try {
    const { apps: official } = (await bridgeCall(page, "refresh_registry")).result;
    // One field: "owner/repo" expands to a GitHub URL, anything else is sent as a URL.
    const url = app.getByLabel("GitHub owner/repo or registry URL (https://….json)");
    for (const [value, message] of [
      ["../..", "https:// URL ending in .json"],
      ["http://registry.test/good.json", "https:// URL ending in .json"],
      ["https://registry.test/missing.json", "Nothing at that URL"],
      ["https://registry.test/empty.json", "already listed"],
    ]) {
      await url.fill(value);
      await add.click();
      await lastToast().toContain(message);
    }
    await expect(app.getByText("No custom registries yet.", { exact: false })).toBeVisible();

    await url.fill("https://registry.test/good.json");
    await add.click();
    await lastToast().toContain("Registry added with 1 repositories");
    await expect(app.getByText("https://registry.test/good.json", { exact: true })).toBeVisible();
    const { result } = await bridgeCall(page, "get_apps");
    expect(result.apps.map((item: { repo: string }) => item.repo)).toContain("example/fixture-app");

    await url.fill("https://registry.test/good.json");
    await add.click();
    await lastToast().toContain("already in use");

    // Refresh re-downloads every source and must keep the added registry's app.
    const refreshButton = app.getByRole("button", { name: "Refresh registries", exact: true });
    const refreshed = page.waitForResponse(
      (response) => response.request().postData()?.includes('"refresh_registry"') ?? false,
    );
    await refreshButton.click();
    expect((await (await refreshed).json()).result).toEqual({ apps: official + 1 });
    await expect(refreshButton).toBeEnabled();
    await lastToast().toContain("already in use");

    await app.getByRole("button", { name: "Remove", exact: true }).click();
    await app.locator(".steam-modal").getByRole("button", { name: "Remove", exact: true }).click();
    await expect(app.getByText("No custom registries yet.", { exact: false })).toBeVisible();
    const after = await bridgeCall(page, "get_apps");
    expect(after.result.apps.map((item: { repo: string }) => item.repo)).not.toContain("example/fixture-app");
  } finally {
    // settings.json is shared across runs; never leave the fixture registry behind.
    await bridgeCall(page, "remove_custom_registry", "https://registry.test/good.json");
  }
});

test("Install buttons and row stats stay on one line, however long the version", async ({ page }) => {
  await page.goto("/?preview=/deckyhub/discover&bridge=http://127.0.0.1:8643");
  await browseAll(page);
  const app = mock(page);
  await expect(app.locator(".deckyhub-app-row").first()).toBeVisible();
  // A 40px button shows as 60 screen pixels in Gaming Mode's 1.5x zoom; a second line makes it taller.
  const heights = await app
    .locator(".deckyhub-app-row button")
    .evaluateAll((buttons) => buttons.map((button) => button.getBoundingClientRect().height));
  expect(Math.max(...heights)).toBeLessThan(62);
  const clipped = await app.locator(".deckyhub-app-row").evaluateAll(
    (rows) =>
      rows.filter((row) => {
        const stats = row.children[4] as HTMLElement;
        return stats.scrollWidth > stats.clientWidth + 1;
      }).length,
  );
  expect(clipped).toBe(0);
});

// The same audit devtools/deck runs on a real Deck: nothing cut off or off screen,
// rows aligned, every control named, text with enough contrast.
const AUDIT = readFileSync(new URL("../../deck/audit.js", import.meta.url), "utf8");
for (const route of ["discover", "updates", "search", "settings", "repositories", ""]) {
  test(`${route || "Quick Access"}: all info visible, aligned and accessible`, async ({ page }) => {
    await page.goto(
      route ? `/?preview=/deckyhub/${route}&bridge=http://127.0.0.1:8643` : "/?bridge=http://127.0.0.1:8643",
    );
    const app = mock(page);
    if (!route) await app.getByRole("button", { name: /^Quick Access tab/ }).click();
    await expect(app.locator(".deckyhub-motion").first()).toBeVisible();
    await page.waitForTimeout(1500);
    const frame = page.frames().find((candidate) => candidate !== page.mainFrame())!;
    expect(await frame.evaluate(`(${AUDIT})(".deckyhub-motion")`)).toEqual([]);
  });
}

test("Discover welcomes a first-time user once", async ({ page }) => {
  await page.addInitScript(() => {
    try {
      localStorage.removeItem("deckyhub-welcome");
    } catch {}
  });
  await page.goto("/?preview=/deckyhub/discover&bridge=http://127.0.0.1:8643");
  const welcome = mock(page).locator(".deckyhub-welcome");
  await expect(welcome.getByText("Welcome to DeckyHub")).toBeVisible();
  await expect(welcome.getByText(/DeckyHub doesn't review these plugins/)).toBeVisible();
  await welcome.getByRole("button", { name: "Got it", exact: true }).click();
  await expect(welcome).toHaveCount(0);
  expect(await pluginFrame(page).evaluate(() => localStorage.getItem("deckyhub-welcome"))).toBe("seen");
});

test("An update card says what the update brings", async ({ page }) => {
  const pluginDir = new URL("../.dev-data/plugins/e2e-mako-notes/", import.meta.url);
  mkdirSync(pluginDir, { recursive: true });
  writeFileSync(
    new URL("plugin.json", pluginDir),
    JSON.stringify({ name: "MAKO - Frame Generation", version: "1.0.0", repository: "eugeniosegala/MAKO" }),
  );
  await mockMakoReleases(page, [
    { ...makoRelease("plugin-v1.2.3", "d".repeat(64)), body: "## Fixes\n- Smoother **frame pacing**" },
  ]);
  try {
    await page.goto("/?preview=/deckyhub/updates&bridge=http://127.0.0.1:8643");
    const card = mock(page).getByRole("heading", { name: "MAKO Decky" }).locator("..");
    await expect(card.locator(".deckyhub-card-notes")).toHaveText(
      /What's new in v1\.2\.3: Fixes • Smoother frame pacing/,
    );
  } finally {
    rmSync(pluginDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("Quick Access keeps to quick actions, and DeckyHub's version reads in normal case", async ({ page }) => {
  const app = mock(page);
  await app.getByRole("button", { name: /^Quick Access tab/ }).click();
  const panel = app.locator(".qam-content");
  await expect(panel.getByRole("button", { name: /^Discover/ })).toBeVisible();
  await expect(panel.getByRole("button", { name: "Export Logs", exact: true })).toHaveCount(0);
  await expect(panel.getByText(/found through two community catalogs/)).toHaveCount(0);
  await expect(panel.getByText(/^DeckyHub v\d/)).toHaveCSS("text-transform", "none");
});

// The mock shows the plugin in an iframe the size of the Deck's screen; a TV is a bigger iframe.
async function setScreen(page: Page, width: number, height: number) {
  await page.setViewportSize({ width: 3900, height: 2300 });
  await page.evaluate(
    ([w, h]) => {
      const frame = document.querySelector<HTMLIFrameElement>("#deck-app")!;
      frame.style.width = `${w}px`;
      frame.style.height = `${h}px`;
    },
    [width, height] as const,
  );
}

// How many cards share the first row of the grid.
const cardsInFirstRow = (page: Page) =>
  mock(page)
    .locator("body")
    .evaluate(() => {
      const tops = [...document.querySelectorAll(".deckyhub-focus-ring")].map(
        (card) => card.getBoundingClientRect().top,
      );
      return tops.filter((top) => Math.abs(top - tops[0]) < 2).length;
    });

for (const [width, height, columns] of [
  [1280, 800, 3],
  [1920, 1080, 5],
  [3840, 2160, 6],
] as const) {
  test(`Items per row: Auto fits ${columns} cards on a ${width}x${height} screen`, async ({ page }) => {
    await bridgeCall(page, "save_settings", { columnsPerRow: 0, density: "default" });
    await page.goto("/?preview=/deckyhub/discover&bridge=http://127.0.0.1:8643");
    await setScreen(page, width, height);
    const app = mock(page);
    await browseAll(page);
    await app.getByRole("button", { name: "Grid", exact: true }).click();
    await expect.poll(() => cardsInFirstRow(page)).toBe(columns);
  });
}

test("A number chosen for Items per row wins over the screen's width", async ({ page }) => {
  try {
    await bridgeCall(page, "save_settings", { columnsPerRow: 2, density: "default" });
    await page.goto("/?preview=/deckyhub/discover&bridge=http://127.0.0.1:8643");
    await setScreen(page, 3840, 2160);
    await browseAll(page);
    await mock(page).getByRole("button", { name: "Grid", exact: true }).click();
    await expect.poll(() => cardsInFirstRow(page)).toBe(2);
  } finally {
    await bridgeCall(page, "save_settings", { columnsPerRow: 0, density: "default" });
  }
});

test("The Large interface scales the page up, and Auto counts the room that leaves", async ({ page }) => {
  try {
    await bridgeCall(page, "save_settings", { columnsPerRow: 0, density: "large" });
    await page.goto("/?preview=/deckyhub/discover&bridge=http://127.0.0.1:8643");
    await setScreen(page, 1920, 1080);
    const app = mock(page);
    await browseAll(page);
    await app.getByRole("button", { name: "Grid", exact: true }).click();
    const page_ = app.locator("body");
    expect(await page_.evaluate(() => document.documentElement.style.getPropertyValue("--dh-scale"))).toBe("1.1");
    expect(
      await page_.evaluate(() => getComputedStyle(document.querySelector(".deckyhub-focus-ring button")!).minHeight),
    ).toBe("52px");
    // 1920 px at 1.1x leaves 1745 px: four cards, where the normal size fits five.
    await expect.poll(() => cardsInFirstRow(page)).toBe(4);
    // Back to the normal size on the same screen.
    await bridgeCall(page, "save_settings", { columnsPerRow: 0, density: "default" });
    await page.reload();
    await setScreen(page, 1920, 1080);
    await browseAll(page);
    await expect.poll(() => cardsInFirstRow(page)).toBe(5);
  } finally {
    await bridgeCall(page, "save_settings", { columnsPerRow: 0, density: "default" });
  }
});

// The mock zooms the page 1.5x like Gaming Mode does, so 1600 px of page is 2400 px of screen.
const ZOOM = 1.5;
const capBox = (page: Page) =>
  mock(page)
    .locator(".deckyhub-page-cap")
    .evaluate((el) => {
      const { x, width } = el.getBoundingClientRect();
      return { x, width, window: innerWidth };
    });

for (const style of ["experimental", "v2"] as const) {
  test(`${style}: a 3840 px screen keeps the page to a readable width, centered`, async ({ page }) => {
    try {
      await bridgeCall(page, "save_settings", { uiStyle: style, columnsPerRow: 0, density: "default" });
      await page.goto("/?preview=/deckyhub/discover&bridge=http://127.0.0.1:8643");
      // The Deck's own screen: the page fills it.
      await expect.poll(async () => (await capBox(page)).width).toBeGreaterThan(1100);
      await setScreen(page, 3840, 2160);
      await expect.poll(async () => Math.round((await capBox(page)).width)).toBe(1600 * ZOOM);
      const box = await capBox(page);
      // Centered: the same margin on both sides.
      expect(Math.abs(box.x - (box.window - box.x - box.width))).toBeLessThan(4);
    } finally {
      await bridgeCall(page, "save_settings", { uiStyle: "default", columnsPerRow: 0, density: "default" });
    }
  });
}

test("V2's pane counts Decky store downloads and gives a store-only plugin no scan dot", async ({ page }) => {
  const storeApp = {
    id: "junkstore",
    name: "Junk-Store",
    repo: "ebenbruyns/junkstore",
    category: "Game Libraries",
    detect: { type: "decky-plugin", names: ["Junk-Store"] },
    asset: { include: [".zip"], exclude: ["source"] },
    assets: [],
    installedVersion: null,
    store: true,
  };
  await page.route(BRIDGE_URL, (route) => {
    const request = route.request();
    if (request.method() === "POST" && request.postDataJSON()?.route === "get_apps")
      return route.fulfill({
        json: { ok: true, result: { apps: [storeApp] } },
        headers: { "Access-Control-Allow-Origin": "*" },
      });
    return route.continue();
  });
  const stats = (route: Route) =>
    route.fulfill({
      json: {
        generatedAt: new Date().toISOString(),
        plugins: { "ebenbruyns/junkstore": { downloads: 10, store: { downloads: 90 } } },
      },
    });
  await page.route(PLUGIN_STATS_URL, stats);
  await page.route(PRERELEASE_STATS_URL, stats);
  const { result: before } = await bridgeCall(page, "get_settings");
  try {
    await bridgeCall(page, "save_settings", { ...before, uiStyle: "v2" });
    await page.goto("/?preview=/deckyhub/discover&bridge=http://127.0.0.1:8643");
    const app = mock(page);
    await expect(app.getByText("↓ 100", { exact: false })).toBeVisible();
    const line = app.getByText("Install this plugin from Decky Loader's Store.", { exact: true });
    await expect(line).toBeVisible();
    await expect(line.locator("span")).toHaveCount(0);
  } finally {
    await bridgeCall(page, "save_settings", before);
  }
});

test("A plugin the Decky store lists updates from the store until the user chooses GitHub for it", async ({ page }) => {
  const plugin = (name: string, installedVersion: string | null) => ({
    id: name,
    name,
    repo: `owner/${name}`,
    category: "Utilities",
    description: `${name} description`,
    detect: { type: "decky-plugin", names: [name] },
    asset: { include: [".zip"], exclude: ["source"] },
    assets: [],
    installedVersion,
    pluginName: installedVersion ? name : undefined,
  });
  const apps = [plugin("fresh", null), plugin("storecopy", "1.0.0"), plugin("githubcopy", "1.1.0")];
  await page.route(BRIDGE_URL, (route) => {
    const request = route.request();
    if (request.method() === "POST" && request.postDataJSON()?.route === "get_apps")
      return route.fulfill({
        json: { ok: true, result: { apps } },
        headers: { "Access-Control-Allow-Origin": "*" },
      });
    return route.continue();
  });
  const stats = (route: Route) =>
    route.fulfill({
      json: {
        generatedAt: new Date().toISOString(),
        plugins: Object.fromEntries(
          apps.map((app) => [app.repo, { downloads: 1, store: { downloads: 1, versions: ["1.0.0"] } }]),
        ),
      },
    });
  await page.route(PLUGIN_STATS_URL, stats);
  await page.route(PRERELEASE_STATS_URL, stats);
  await page.goto("/?preview=/deckyhub/discover&bridge=http://127.0.0.1:8643");
  const app = mock(page);
  await browseAll(page);
  const card = (name: string) =>
    app
      .locator(".deckyhub-focus-ring")
      .filter({ hasText: `${name} description` })
      .first();
  const managed = "Update source: Decky Store. Install and update this plugin there.";
  for (const name of ["fresh", "storecopy"]) {
    await expect(card(name).getByText(managed)).toBeVisible();
    await expect(card(name).getByRole("button", { name: /^(Install|Update)/ })).toHaveCount(0);
  }
  // A version the store doesn't list gets no GitHub update either, until the user says so.
  await expect(card("githubcopy").getByText(managed)).toBeVisible();
  await expect(card("githubcopy").getByRole("button", { name: /^(Install|Update)/ })).toHaveCount(0);
  // The Manage window of a store copy offers no install of any kind, and no Skip version.
  await card("storecopy").getByRole("button", { name: "Manage", exact: true }).click();
  await mock(page).getByRole("menuitem", { name: "Manage" }).click();
  const modal = app.locator(".steam-modal");
  await expect(modal.getByText(managed).first()).toBeVisible();
  await expect(modal.getByRole("button", { name: "Pin at v1.0.0" })).toBeVisible();
  await expect(modal.getByRole("button", { name: /^(Install|Update|Reinstall|Downgrade|Skip)/ })).toHaveCount(0);
});

test("Updates offers a Decky store plugin's newer GitHub release as a choice, not as an update", async ({ page }) => {
  const repo = "owner/githubcopy";
  const apps = [
    {
      id: "githubcopy",
      name: "githubcopy",
      repo,
      category: "Utilities",
      description: "githubcopy description",
      detect: { type: "decky-plugin", names: ["githubcopy"] },
      asset: { include: [".zip"], exclude: ["source"] },
      assets: [],
      installedVersion: "1.0.0",
      pluginName: "githubcopy",
    },
  ];
  await page.route(BRIDGE_URL, (route) => {
    const request = route.request();
    if (request.method() === "POST" && request.postDataJSON()?.route === "get_apps")
      return route.fulfill({
        json: { ok: true, result: { apps } },
        headers: { "Access-Control-Allow-Origin": "*" },
      });
    return route.continue();
  });
  const stats = (route: Route) =>
    route.fulfill({
      json: {
        generatedAt: new Date().toISOString(),
        plugins: { [repo]: { downloads: 1, store: { downloads: 1, versions: ["1.0.0"] } } },
      },
    });
  await page.route(PLUGIN_STATS_URL, stats);
  await page.route(PRERELEASE_STATS_URL, stats);
  try {
    await page.goto("/?preview=/deckyhub/updates&bridge=http://127.0.0.1:8643");
    const app = mock(page);
    const offers = app.locator(".deckyhub-store-offers");
    await expect(offers).toContainText("Newer on GitHub than in the Decky Store");
    await expect(offers).toContainText(repo);
    await expect(app.getByRole("heading", { name: "DeckyHub has no updates to offer." })).toBeVisible();
    await expect(app.getByRole("button", { name: /^Update to/ })).toHaveCount(0);
    await offers.getByRole("button", { name: "Choose GitHub updates" }).click();
    const modal = app.locator(".steam-modal");
    await expect(modal).toContainText("is not in the Decky Store's list");
    await expect(modal).toContainText("This installs nothing");
    await modal.getByRole("button", { name: "Use GitHub for this plugin" }).click();
    // Now it is an update like any other, and the choice is saved.
    await expect(app.getByRole("button", { name: /^Update to/ })).toBeVisible();
    await expect(offers).toHaveCount(0);
    await expect
      .poll(async () => (await bridgeCall(page, "get_settings")).result.repoSettings[repo]?.storeSource)
      .toBe("github");
  } finally {
    await bridgeCall(page, "save_repo_settings", repo, { channel: "stable" });
  }
});

test("Settings offers the Large interface, which makes controls and text bigger", async ({ page }) => {
  const app = mock(page);
  try {
    await app.getByRole("button", { name: "/deckyhub/settings" }).click();
    await app.getByLabel("Interface").selectOption({ label: "Large" });
    await expect
      .poll(() => app.locator("body").evaluate(() => document.documentElement.style.getPropertyValue("--dh-scale")))
      .toBe("1.1");
    await app.getByLabel("Interface").selectOption({ label: "Default" });
    await expect
      .poll(() => app.locator("body").evaluate(() => document.documentElement.style.getPropertyValue("--dh-scale")))
      .toBe("");
  } finally {
    await bridgeCall(page, "save_settings", { columnsPerRow: 0, density: "default" });
  }
});

test("Search shows a catalog-only result's stars from stats.json, and none when unknown", async ({ page }) => {
  // GitHub returns nothing, so every result comes from the catalog.
  await page.route("https://api.github.com/search/repositories**", (route) => route.fulfill({ json: { items: [] } }));
  await page.route("**/stats.json*", (route) =>
    route.fulfill({ json: { plugins: { "mubaraknumann/unifideck": { stars: 7 } } } }),
  );
  await page.goto("/?preview=/deckyhub/search&bridge=http://127.0.0.1:8643");
  const app = mock(page);
  const row = (name: string) => app.getByRole("heading", { name }).locator("xpath=ancestor::*[.//button][1]");
  await app.getByLabel("Search GitHub").fill("unifideck");
  await app.getByLabel("Search GitHub").press("Enter");
  await expect(row("mubaraknumann/unifideck")).toContainText("★ 7", { timeout: 30_000 });
  await app.getByLabel("Search GitHub").fill("eugeniosegala/mako");
  await app.getByLabel("Search GitHub").press("Enter");
  await expect(row("eugeniosegala/MAKO")).toBeVisible({ timeout: 30_000 });
  await expect(row("eugeniosegala/MAKO")).not.toContainText("★");
});
