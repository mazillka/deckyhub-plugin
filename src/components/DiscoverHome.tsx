import { DialogButtonPrimary as Button, Focusable } from "@decky/ui";
import type { ReactNode } from "react";
import { useT } from "../i18n";
import type { SortOrder } from "../sorting";
import type { App } from "../types";
import { colors, ellipsis } from "../styles";
import { compactButtonStyle } from "../utils";
import { FocusableGrid } from "./FocusableGrid";
import { keepInView } from "./KeepInView";

// Discover's home shelves, each the top of the list in one order, with See all for the rest.
const SHELVES = [
  ["popular", "downloads"],
  ["rising", "rising"],
  ["recent", "updated"],
  ["new", "added"],
] as const;

// One line each, all the same height, as wide as their text (equal fifths cut
// "Frame Generation" short on a Deck); "…" only if a row truly can't fit.
const chipStyle = {
  ...compactButtonStyle,
  marginBottom: 0,
  padding: "4px 8px",
  borderRadius: 999,
  display: "flex",
  justifyContent: "center",
  gap: "0.3em",
  whiteSpace: "nowrap" as const,
};
// Category chips per row. Rows are explicit, like FocusableGrid's: Steam's D-pad can't move down a wrapped row.
const CHIPS_PER_ROW = 5;

// Category chips with counts (biggest first), then the shelves.
export function DiscoverHome({
  total,
  categories,
  shelf,
  onBrowse,
  renderGrid,
}: {
  total: number;
  categories: (readonly [string, number])[];
  shelf: (order: SortOrder) => App[];
  onBrowse: (category: string, sort?: SortOrder) => void;
  renderGrid: (apps: App[]) => ReactNode;
}) {
  const t = useT();
  return (
    <>
      <div className="deckyhub-category-chips">
        <FocusableGrid
          fit
          items={[["", total] as const, ...categories]}
          columns={CHIPS_PER_ROW}
          keyFor={([category]) => category}
        >
          {([category, count]) => (
            <Button style={chipStyle} onClick={() => onBrowse(category)}>
              <span style={ellipsis}>{category || t("discover.allPlugins")}</span>{" "}
              <span style={{ opacity: 0.7, flexShrink: 0 }}>{count}</span>
            </Button>
          )}
        </FocusableGrid>
      </div>
      {/* A shelf with nothing in it (Rising this week before the registry has a week of counts) is left out. */}
      {SHELVES.filter(([, order]) => shelf(order).length > 0).map(([name, order]) => (
        <section key={name} className={`deckyhub-shelf-${name}`}>
          <Focusable
            flow-children="right"
            onFocus={keepInView}
            style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 8 }}
          >
            <h3 style={{ margin: 0, flex: 1, color: colors.text, fontSize: "1.2em" }}>{t(`discover.${name}`)}</h3>
            <div style={{ flex: "0 0 150px" }}>
              <Button style={{ ...compactButtonStyle, marginBottom: 0 }} onClick={() => onBrowse("", order)}>
                {t("discover.seeAll")} ›
              </Button>
            </div>
          </Focusable>
          {renderGrid(shelf(order))}
        </section>
      ))}
    </>
  );
}
