# DeckyHub skills

Use these project skills when working in this repository.

## User choice

**The user decides** (the [user-choice skill](.agents/skills/user-choice/SKILL.md)): checks report signs, never verdicts, and every install or update says what, from where and at what risk. Follow it before changing badges, warnings, checks, confirmations or update sources.

## Code quality

Code must be well organized, easy for people to read and review, and follow Decky Loader's plugin conventions. The [code-quality skill](.agents/skills/code-quality/SKILL.md) has the rules and a review checklist; use it when writing, reviewing or refactoring code.

Code must be readable by people and easy to maintain: for the lines themselves (short flat functions, clear names, no nested ternaries, comments that say why, one home per fact, a test with every change) use the [readable-code skill](.agents/skills/readable-code/SKILL.md) whenever you write or review code.

No duplicated code and no hardcoded values or magic numbers: the [no-duplication skill](.agents/skills/no-duplication/SKILL.md) says where each kind of fact lives and how to remove copies; use it whenever you add a number, string, color, URL or block that might already exist.

## Working on a change

- Before finishing any change to the UI, badges, wording, settings or registry data, use the [regression-guard skill](.agents/skills/regression-guard/SKILL.md) to check it reaches every place it must.
- A change to what a plugin card, row, details pane or window says must stay equally informative in all three UI styles: the [ui-style-parity skill](.agents/skills/ui-style-parity/SKILL.md).
- Remote Install (the device-side listener and the Paired devices page): the [remote-install skill](.agents/skills/remote-install/SKILL.md).
- Retaking screenshots, promo images or the GIF: the [refresh-screenshots skill](.agents/skills/refresh-screenshots/SKILL.md).
- Before bulk edits, committing or pushing: the [safe-edits skill](.agents/skills/safe-edits/SKILL.md).
- Splitting planning from implementation: the [plan-then-implement skill](.agents/skills/plan-then-implement/SKILL.md).
- Keeping context and output small: the [token-efficiency skill](.agents/skills/token-efficiency/SKILL.md).

## Backward compatibility

DeckyHub is in production: an update must keep existing users' settings, caches, self-update path and registry data working, and new behavior is opt-in. Follow the `compatibility` skill before changing any of them.

## Branches

- `develop` is the integration branch: branch every feature, fix and pre-release from `origin/develop` and open its PR against `develop`.
- `main` holds stable releases only. It changes only through a PR from `develop` when cutting a stable `vX.Y.Z`; never branch from it or target it with feature work.
- Pre-release tags (`vX.Y.Z-rc.N`) are cut from `develop`; stable tags from `main`. Details in [CONTRIBUTING.md](CONTRIBUTING.md#releases).
- Any change to the website: make it in [mazillka/deckyhub-site](https://github.com/mazillka/deckyhub-site).
- Cleaning up or adding tests: the [test-hygiene skill](.agents/skills/test-hygiene/SKILL.md) finds fake tests (they can't fail, test a mock or copy the source) and duplicates, and shows how to remove them without losing coverage.
- Starting work, merging, the back-merge after a stable release and cleaning up old branches: the [branches skill](.agents/skills/branches/SKILL.md).

## Steam Deck UI

- Verify UI behavior in the mock and on real Steam Deck hardware before release (the `deck-test` skill drives a real Deck through its debugger). Controller-focus and modal rules are in [AGENTS.md](AGENTS.md#development-rules).
- Steam only scrolls to follow focus: text above a page's first focusable control is unreachable by controller. Wrap it in `<Focusable onActivate={() => {}}>` so D-pad up can land on it.
- Clickable non-button elements need both `onActivate` (A button) and `onClick` (touchscreen).
- Open web pages with `openExternalWeb()`, never `Navigation.NavigateToExternalWeb()`: without it, coming back from Steam's browser leaves the D-pad dead (AGENTS.md has why).
- Every new user-facing string needs its key, translated, in every `src/i18n/*.ts` language file (`en.ts` is the type source `tsc` enforces); the `localization` skill has the rules and checks. Reuse an existing translation when the text already exists.
- Split UI into components: pages keep state and loading, each visual section is a component in `src/components/`, and look-alike screens share one. The full rule is in [AGENTS.md](AGENTS.md#development-rules).
- Size for the Deck, not the browser: Steam's text is about 16px, dialogs about 980px wide, and a `DropdownItem` puts its label beside the menu unless `layout="below"`, which cuts long values off in a narrow column. Keep at most four menus in a row, and give a search field its own line.

## Decky Loader

- `utilities/install_plugin` shows Decky's own confirm dialog; `utilities/uninstall_plugin` deletes the plugin and its settings immediately — always confirm first.
- Check route names and behavior in decky-loader's `backend/decky_loader/utilities.py` and `browser.py` before relying on them.

## GitHub API

- Every release lookup goes through `fetchReleases(repo)` in `src/releases.ts` (one shared per-repo cache); don't add separate GitHub fetches.
- Repos in the official registry are answered from its release index (one raw.githubusercontent.com file, no API calls); the API is only for repos the index lacks and for Search.
- `stats.json` from the registry's release index is a contract with the registry: read only fields it already sends, and keep `PluginStats` and `AUDIT_WARNINGS` in step with it (the `deckyhub-registry` skill explains).
- Unauthenticated use gets 60 requests/hour per IP (10/min for search): count the requests a change adds. `GET /rate_limit` is free.

## Verification

Commands are in [AGENTS.md](AGENTS.md#commands).

## Test hygiene

Every test must be able to fail when the behavior it names breaks. Delete fake and redundant tests rather than keeping them for the count; when you touch a test file, clean up what you find there.

- Fake: asserts only what a mock, fixture or `route.fulfill` stub was set up to return; checks a constant against itself; passes with the code under test removed or stubbed out; or catches every error so nothing can fail.
- Mislabeled: the name says something different from what the test asserts (e.g. `..._defaults_to_false` asserting `True`). Rename it to match the code if the behavior is intended; otherwise fix the code.
- Redundant: covers the same behavior and branch as another test with no new input or edge case, including a backend unit test duplicated by an E2E test (or the reverse) at no extra depth. Keep the cheaper or more specific one.
- Before deleting, name the test that still covers the behavior, or confirm the behavior is gone. If nothing else covers it, rewrite the test so it can fail; don't delete it.
- To check that a test is real, break the code it covers and confirm it fails, then revert.

## Browser tests and the mock

- Mocked GitHub list endpoints (`/releases?per_page=20`, …) must return arrays, like the real API.
- `devtools/decky-mock/.dev-data/settings.json` is shared by the interactive mock and the E2E bridge: tests that depend on settings reset them first and restore them in `finally`. Don't use `--repeat-each` on them (it runs copies in parallel on that file).
- Fake Decky Loader with `page.addInitScript` setting `window.DeckyBackend` to record calls; seed installed plugins as `.dev-data/plugins/<name>/plugin.json` and remove them in `finally`.
- Send keys from a locator inside the mock's iframe (`locator.press`); `page.keyboard` goes to the outer page.
- Wait for async-loaded state (e.g. the saved token appearing) before typing into a field.
- Restart `dev-server.py` after backend changes — it doesn't reload `main.py` or `py_modules/`, and a stale bridge shows blank pages.
- When timing in the in-app browser pane, use a `MutationObserver`, not `setTimeout` polling: background timers are throttled to ~1 s.

## Docs and website

Every change that alters what a user sees or does updates the docs in the same PR.

- User-visible behavior (screens, buttons, settings, install/download flow): update README's matching section. If the website's pages describe it, change them in mazillka/deckyhub-site too.
- Registry apps added, removed or renamed: that's a [mazillka/deckyhub-registry](https://github.com/mazillka/deckyhub-registry) PR only, see the [deckyhub-registry skill](.agents/skills/deckyhub-registry/SKILL.md). The website downloads its catalog from it at deploy time.
- Screenshots: replace the JPEG in `screenshots/` (the README's), and copy it to mazillka/deckyhub-site, which keeps its own.
- Architecture, commands or dev rules change: update `AGENTS.md`; release or contribution steps: `CONTRIBUTING.md`.
- Before finishing, grep the docs for names you renamed or removed.

## Security

- Download only GitHub release assets that belong to the selected repository.
- Treat repository names and imported files as untrusted input; validate them at the backend boundary.
- Preserve SHA-256 verification for DeckyHub self-updates. Other plugins may install without a checksum (Decky receives an empty hash).

## Dependencies

- Keep every package and pinned Action current: the [update-dependencies skill](.agents/skills/update-dependencies/SKILL.md) updates the root, the decky-mock and the workflows together in one PR.

## Release

- One topic per PR (PRs are squash-merged, see CONTRIBUTING.md); the PR must typecheck.
- Push a `v*` tag only after all checks pass.
- Cut a release only when the plugin ZIP changes (`plugin.json`, `main.py`, `py_modules/`, `src/`, `package.json`). Docs-, website- or `devtools/`-only changes ship by merging to `main`, with no version bump; a release with no plugin change still pings every user with an update toast.
- If the release workflow fails after the tag is pushed, fix it and bump to the next rc; never move a published tag.
- Changes to install/download/uninstall behavior also update README, `CONTRIBUTING.md` and `AGENTS.md`, which describe that policy.
- Release steps: [CONTRIBUTING.md](CONTRIBUTING.md#releases). Release notes (every release, pre-releases too): the [release-notes skill](.agents/skills/release-notes/SKILL.md) and the Release section of [AGENTS.md](AGENTS.md#release).
