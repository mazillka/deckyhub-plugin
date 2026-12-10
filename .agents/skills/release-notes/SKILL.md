---
name: release-notes
description: Write the notes for a DeckyHub plugin release (pre-releases too) - what to cover, the sections, what to keep from the workflow's own notes, and how the website shows them. Use when cutting, rewriting or checking a plugin release's notes.
---

# DeckyHub release notes

`release.yml` publishes every `v*` release with generated notes (raw pull request titles) and a **Security checks** section. Replace the body so it reads like what is below, and keep that section.

## The rules (the same in every DeckyHub repository)

- **Write for the person deciding whether to update**, in plain words: what they will see or can now do. Not file, function or script names, commit hashes, pull request numbers (credit people by their GitHub handle instead, below), version-bump commits, a "What's Changed" list or a "Full Changelog" link.
- **Cover everything since the previous release**, described as it ends up. A feature renamed or moved twice is one line in its final form. A release also covers what an earlier pre-release said, because many readers skip pre-releases.
- **Group under New, Changed and Fixed** (leave out empty groups). Internal-only work (refactors, tests, tooling, dependency updates) is at most a short **Under the hood** list. Add **Try it on your device** when the release touches the interface, controller navigation or installing: a short list of what to check by hand.
- **Make it nice to read**, in plain Markdown only: deckyhub.com shows a stable release's notes with headings, lists, bold, italics, code, links and quotes, and drops tables, task checkboxes and alert boxes.
  - Start with a quote block (`>`) of one or two sentences: what this release is about. A pre-release says it is for testers and that everything from the previous pre-release is included. Say, when it is true, that nothing in settings, backups or installed plugins is changed or migrated.
  - Give each group an emoji heading: `## 🆕 New`, `## ✨ Changed`, `## 🛠 Fixed`, `## 🔧 Under the hood`, `## 🧑‍🔧 Try it on your device`. Split a long group under `###` headings by area (for example "Desktop installer" and "In the app").
  - A fix that people will recognise says what happened before and what happens now: "*Before:* … *Now:* …". Lead each item with a short bold phrase.
  - Under **Try it on your device**, say what was checked on a device and what was not, then list what testers should check. `## Security checks` keeps its plain heading, as the last section.
- **Say exactly what was and wasn't tested.** Write "checked on a device", "only in automated tests" or "not tried on a device" as the case is, and say which part needs testers. Never write that every release, or this one, is tested on real hardware unless it was: that is a promise about the future that the next pre-release breaks.
- **Say what it depends on.** If a feature needs data or a release in another repository, or shows up only after the website's next release, say so in one line.
- **Name who reported each fixed bug.** End a **Fixed** line with "reported by @handle", linking the person who opened the issue or first described the bug (in an issue, discussion or pull request), not whoever fixed it. Several reporters: name them all. Found by the maintainers, an automated check or an agent: name no one.
- **Credit the pull request authors.** End the notes with a **Thanks** line naming, by `@handle`, every person whose pull request is in the release, first-time contributors included. Leave out the maintainer (@mazillka) and bots (Dependabot, Renovate, `github-actions`); with no one left, there is no **Thanks** line.
- **Say which text is machine-translated** when a release adds text in other languages: one line, "New text in other languages is machine-translated."
- **Wording:** say "your device", "Decky plugins" or "Decky Loader", never "Steam Deck" or "your Deck": DeckyHub runs wherever Decky Loader does. No verdicts ("safe", "risky"); say what a check found and what it can't show.

## How

1. Find the range: the previous release tag of the same kind (see below) up to this one. List the changes: `git log --no-merges <previous>..<tag>`. Read what each one changes for a user; don't copy the titles.
   For the credits, list the merged pull requests in the range with their authors and the issues they close: `gh pr list --state merged --base <branch> --search "merged:>=<previous tag's date>" --json number,title,author,closingIssuesReferences`, then `gh issue view <n> --json author` for each closed issue that is a bug. A fix with no linked issue: read its pull request and commits for who reported it.
2. Draft the notes in a file, outside the repository's working tree. Read them back against the rules: every claim true of this tag, every link working, nothing internal left.
3. Publish with `gh release edit <tag> --notes-file <file>` only when the user asked for the release or approves the notes. Never move a published tag to fix its notes: edit the notes in place.
4. Check it: `gh release view <tag>` shows the notes you wrote, the pre-release flag is right and nothing the workflow adds later was dropped.

## Only in this repository

- **Previous release:** for a pre-release (`vX.Y.Z-rc.N`) the previous tag of any kind. For a stable release the previous *stable* tag, so someone coming from the last stable version reads everything, even what earlier pre-releases already said.
- **Keep the Security checks section.** It starts with `## Security checks` and is the last section: the ClamAV scan with its report link, the VirusTotal and MetaDefender results with their report links, the Desktop installer's line and CodeQL. Copy it from the generated body into your file. `desktop-scan-notes` edits only the `- **Desktop installer` line after publishing, so rewrite the notes once that job has finished, or copy that line too.
- **Drop** the generated `## What's Changed` list and the `Full Changelog` line.
- **The website** (deckyhub.com/releases.html, built by deckyhub-site) shows stable releases only and puts the Security checks section in a collapsed box; a pre-release's notes are for testers. So a stable release's notes must read well on their own, and the section heading must stay exactly `## Security checks`.
- **Honesty about hardware:** AGENTS.md asks for testing on a device before a release. If that didn't happen for a pre-release, the notes say so under **Try it on your device**.
- **Registry data:** a feature that reads new registry data says which registry release has it.
