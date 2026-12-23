import { DialogButtonPrimary as Button, PanelSection, PanelSectionRow } from "@decky/ui";
import { openExternalWeb } from "../external";
import { FaExternalLinkAlt, FaGithub, FaHeart, FaInfoCircle } from "react-icons/fa";
import { useT } from "../i18n";
import { compactButtonStyle, ellipsis, sectionDividerStyle } from "../utils";
import { Card, IconNote } from "./Card";

// The community catalogs most listed plugins were found through (see the
// registry's scripts/discover.py), credited in About.
const CATALOGS = [
  {
    name: "Decky Plugins Explorer",
    author: "SafetZahirovic",
    url: "https://github.com/SafetZahirovic/decky-plugins-explorer",
  },
  { name: "Decky Extended Plugins", author: "beallio", url: "https://github.com/beallio/decky-plugins-extended" },
];

// People other than the maintainer who have contributed to DeckyHub's repositories (by hand while the list
// is short; the site's about.html names the same people).
const CONTRIBUTORS = ["Dragonk", "PrivateiFox", "SnakeTheDev"];

const DECKY = {
  name: "Decky Loader",
  author: "SteamDeckHomebrew",
  url: "https://github.com/SteamDeckHomebrew/decky-loader",
};

// beallio's Rust fork, which the desktop installer offers next to the official loader.
const DECKY_FORK = {
  name: "Decky Loader (Rust fork)",
  author: "beallio",
  url: "https://github.com/beallio/decky-loader",
};

// What DeckyHub is and who to thank, at the bottom of the Quick Access panel.
export function AboutSection() {
  const t = useT();
  const link = (catalog: typeof DECKY) => (
    <PanelSectionRow key={catalog.url}>
      {/* Name and author on a line each: as one sentence it wrapped to three in the panel. */}
      <Button
        style={compactButtonStyle}
        aria-label={t("settings.catalogBy", { name: catalog.name, author: catalog.author })}
        onClick={() => openExternalWeb(catalog.url)}
      >
        <FaExternalLinkAlt />
        <span aria-hidden style={{ display: "grid", minWidth: 0, textAlign: "left" }}>
          <span>{catalog.name}</span>
          <small style={{ ...ellipsis, opacity: 0.7 }}>@{catalog.author}</small>
        </span>
      </Button>
    </PanelSectionRow>
  );
  return (
    <Card>
      <PanelSection title={t("settings.about")}>
        <PanelSectionRow>
          <IconNote icon={<FaInfoCircle />}>{t("settings.aboutText")}</IconNote>
        </PanelSectionRow>
        <PanelSectionRow>
          <Button
            style={compactButtonStyle}
            onClick={() => openExternalWeb("https://github.com/mazillka/deckyhub-plugin")}
          >
            <FaGithub /> {t("settings.aboutSource")}
          </Button>
        </PanelSectionRow>
        <div aria-hidden style={sectionDividerStyle} />
        <PanelSectionRow>
          <IconNote icon={<FaHeart />}>{t("settings.thanks")}</IconNote>
        </PanelSectionRow>
        {CATALOGS.map(link)}
        <div aria-hidden style={sectionDividerStyle} />
        <PanelSectionRow>
          <IconNote icon={<FaHeart />}>{t("settings.thanksDecky")}</IconNote>
        </PanelSectionRow>
        {link(DECKY)}
        {link(DECKY_FORK)}
        <div aria-hidden style={sectionDividerStyle} />
        <PanelSectionRow>
          <IconNote icon={<FaHeart />}>
            {t("settings.thanksContributors", { names: CONTRIBUTORS.map((name) => `@${name}`).join(", ") })}
          </IconNote>
        </PanelSectionRow>
      </PanelSection>
    </Card>
  );
}
