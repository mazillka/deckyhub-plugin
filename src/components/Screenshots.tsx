import { useState } from "react";
import type { TFunc } from "../i18n/en";
import { colors } from "../styles";
import { sectionTitleStyle } from "./DetailsParts";

// Pictures from the plugin's README (the registry's stats.json screenshots), as its author posted them. Two to a row,
// so the D-pad's vertical scroll reaches every one; one that fails to load is left out.
export function Screenshots({ t, urls }: { t: TFunc; urls?: string[] }) {
  const [failed, setFailed] = useState<string[]>([]);
  const shown = (urls ?? []).filter((url) => url.startsWith("https://") && !failed.includes(url)).slice(0, 4);
  if (!shown.length) return null;
  return (
    <div className="deckyhub-details-screenshots" style={{ display: "grid", gap: 6 }}>
      <h3 style={sectionTitleStyle}>{t("details.screenshots")}</h3>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 8 }}>
        {shown.map((url) => (
          <img
            key={url}
            src={url}
            alt=""
            loading="lazy"
            referrerPolicy="no-referrer"
            onError={() => setFailed((list) => [...list, url])}
            style={{ width: "100%", maxHeight: 200, objectFit: "contain", borderRadius: 8, background: "#0b0f14" }}
          />
        ))}
      </div>
      <small style={{ color: colors.muted }}>{t("details.screenshotsNote")}</small>
    </div>
  );
}
