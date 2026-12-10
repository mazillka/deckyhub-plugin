import { DialogButtonPrimary as Button } from "@decky/ui";
import { useEffect, useState } from "react";
import { openExternalWeb } from "../external";
import type { TFunc } from "../i18n/en";
import { fetchVideos } from "../registryData";
import { colors } from "../styles";
import { modalButtonStyle } from "../utils";
import { videosOf, type Video } from "../videos";
import { sectionTitleStyle } from "./DetailsParts";

// Videos about the plugin from the registry (videos.json), each opening on YouTube in Steam's browser. Listed
// because they're about the plugin, not reviewed; nothing is shown while the file has none or can't be read.
export function Videos({ t, repo, closeModal }: { t: TFunc; repo: string; closeModal?: () => void }) {
  const [videos, setVideos] = useState<Video[]>([]);
  useEffect(() => {
    let active = true;
    fetchVideos().then(
      (all) => active && setVideos(videosOf(all, repo)),
      () => undefined,
    );
    return () => {
      active = false;
    };
  }, [repo]);
  if (!videos.length) return null;
  return (
    <div className="deckyhub-details-videos" style={{ display: "grid", gap: 6 }}>
      <h3 style={sectionTitleStyle}>{t("details.videos")}</h3>
      {videos.map((video) => (
        <Button
          key={video.url}
          style={{ ...modalButtonStyle, justifyContent: "flex-start", textAlign: "left" }}
          onClick={() => {
            // Close first, or Steam's browser opens underneath this window.
            closeModal?.();
            openExternalWeb(video.url);
          }}
        >
          {video.title} · {video.channel}
        </Button>
      ))}
      <small style={{ color: colors.muted }}>{t("details.videosNote")}</small>
    </div>
  );
}
