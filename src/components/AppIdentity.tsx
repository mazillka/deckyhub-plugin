import { useEffect, useState, type CSSProperties } from "react";
import { fetchPluginIcons, registryChannel } from "../registryData";
import { useShowPluginIcons } from "../uiStyle";
import { colors } from "../styles";
import type { App } from "../types";

const monogramStyle = {
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  width: 40,
  height: 40,
  borderRadius: 8,
  color: colors.text,
  fontWeight: 700,
  letterSpacing: "0.02em",
};

// Up to two initials, e.g. "Decky LSFG-VK" -> "DL".
const monogram = (name: string) =>
  name
    .split(/[\s-]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => word[0].toUpperCase())
    .join("");
// A stable hue per category, so every card in a category shares its color.
export const categoryHue = (category: string) =>
  [...category].reduce((hash, char) => (hash * 31 + char.charCodeAt(0)) % 360, 7);

// Some publish.image values are screenshots. Keep the initials until a square icon actually loads.
function PluginIcon({ repo, initials }: { repo: string; initials: string }) {
  const [url, setUrl] = useState<string>();
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let current = true;
    void fetchPluginIcons().then((icons) => {
      if (current) setUrl(icons?.get(repo.toLowerCase()));
    });
    return () => {
      current = false;
    };
  }, [repo]);
  return (
    <>
      {!ready && initials}
      {url && (
        <img
          alt=""
          src={url}
          loading="lazy"
          referrerPolicy="no-referrer"
          draggable={false}
          onLoad={({ currentTarget: image }) => {
            if (image.naturalWidth > 0 && image.naturalWidth === image.naturalHeight) setReady(true);
            else setUrl(undefined);
          }}
          onError={() => setUrl(undefined)}
          style={{
            position: "absolute",
            inset: 0,
            width: "100%",
            height: "100%",
            objectFit: "contain",
            opacity: ready ? 1 : 0,
          }}
        />
      )}
    </>
  );
}

export function AppMonogram({ app, style }: { app: App; style?: CSSProperties }) {
  const showIcon = useShowPluginIcons() && app.official;
  const initials = monogram(app.name);
  return (
    <div
      aria-hidden
      style={{
        ...monogramStyle,
        position: "relative",
        overflow: "hidden",
        flexShrink: 0,
        background: `hsl(${categoryHue(app.category)} 45% 32%)`,
        ...style,
      }}
    >
      {showIcon ? <PluginIcon key={registryChannel + ":" + app.repo} repo={app.repo} initials={initials} /> : initials}
    </div>
  );
}
