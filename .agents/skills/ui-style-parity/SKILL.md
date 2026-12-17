---
name: ui-style-parity
description: Keep the three UI styles (Classic, Cards, Split) equally informative, so a user can decide in any of them. Use when adding or changing anything a plugin card, row, tile, details pane or window says - a fact, badge, warning, count, date, note or error - or when changing one style's layout.
---

# Every style shows the same facts

The user picks a style for how it looks, never for how much it tells them. The `user-choice` skill says which facts people need; this one says where they must show up. The saved values are `default` (Classic), `experimental` (Cards) and `v2` (Split).

## Where each style draws a plugin

| Style   | List                                                       | Facts in full                           |
| ------- | ---------------------------------------------------------- | --------------------------------------- |
| Classic | `components/AppCard.tsx` (tile and row)                    | Manage window                           |
| Cards   | `components/experimental/ExpAppCard.tsx` (row and tile)    | Manage window (`ExpDetailsLayout.tsx`)  |
| Split   | `components/v2/V2Parts.tsx` (`Row`)                        | `Detail`, the pane beside the list      |

`AppBadges`, `AppStats` and `FindingsSummary` are shared. Split's pane does **not** use `AppBadges`: it lists the badges and findings itself, so a new one added there reaches Classic and Cards only.

## When a fact changes

1. Add it to a shared component when you can, then check the table: does each style render that component?
2. Split: add it to `Detail` / `ScanFacts`. A new finding belongs in `src/findings.ts`, which the pane reads.
3. Say what is missing too ("Not scanned yet", "ZIP match unverified"), and the same words in every style.
4. Check each style with the same plugin: an installed one with an update, one with warnings, one that failed to load. Compare line by line.
5. Quick Access has its own list (`QuickAccessPanel.tsx`, `ExpQuickAccess.tsx`): check it too.

Known gaps: Split and the list rows don't mark a warning as pre-release only, and Classic's list layout leaves out the release date.
