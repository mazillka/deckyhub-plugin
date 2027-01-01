import { useT } from "../i18n";
import { colors, tint } from "../styles";
import type { UpdateChannel, View } from "../types";
import { pillStyle } from "./badgeStyles";
import { countBadgeStyle } from "./QuickAccessNav";

// Beside a page's title: Updates' count, and a note when the
// registry's develop list is on (Settings > Repositories), so a plugin that's only being
// tested isn't a surprise.
export function ContentBadge({
  view,
  updateCount,
  registryChannel,
}: {
  view: View;
  updateCount: number;
  registryChannel: UpdateChannel;
}) {
  const t = useT();
  return (
    <>
      {view === "updates" && updateCount > 0 && (
        <span
          className="deckyhub-update-count"
          title={t("toast.updatesAvailable", { count: updateCount })}
          style={countBadgeStyle}
        >
          {updateCount}
        </span>
      )}
      {registryChannel === "prerelease" && (
        <span
          className="deckyhub-registry-channel"
          style={{
            ...pillStyle,
            marginLeft: 8,
            whiteSpace: "nowrap",
            ...tint(colors.prerelease),
            verticalAlign: "middle",
          }}
        >
          {t("view.prereleaseRegistry")}
        </span>
      )}
    </>
  );
}
