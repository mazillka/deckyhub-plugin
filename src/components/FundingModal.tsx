import { DialogButtonPrimary as Button, Focusable } from "@decky/ui";
import { useMemo } from "react";
import qrcode from "qrcode-generator";
import { FaExternalLinkAlt } from "react-icons/fa";
import { openExternalWeb } from "../external";
import type { TFunc } from "../i18n/en";
import { colors } from "../styles";
import type { FundingLink } from "../types";
import { iconRow } from "../utils";
import { WideModalRoot } from "./WideModal";

type Link = FundingLink;

// GitHub's names for the platforms (KO_FI, BUY_ME_A_COFFEE...), as words.
const platformName = (platform: string) =>
  platform
    .replace(/_/g, " ")
    .toLowerCase()
    .replace(/(^| )\w/g, (c) => c.toUpperCase());

function FundingRow({ t, link, closeModal }: { t: TFunc; link: Link; closeModal?: () => void }) {
  const qr = useMemo(() => {
    const code = qrcode(0, "M");
    code.addData(link.url);
    code.make();
    return code.createDataURL(4, 8);
  }, [link.url]);
  return (
    <div style={{ display: "flex", gap: 16, alignItems: "center", textAlign: "left" }}>
      <img src={qr} alt="" style={{ width: 130, height: 130, imageRendering: "pixelated", flex: "none" }} />
      <div style={{ display: "grid", gap: 8, flex: 1, minWidth: 0 }}>
        <strong>{platformName(link.platform)}</strong>
        <code style={{ color: colors.accent, overflowWrap: "anywhere" }}>{link.url.replace("https://", "")}</code>
        <Button
          style={{ ...iconRow, margin: 0, width: "auto", minWidth: 150 }}
          onClick={() => {
            closeModal?.();
            openExternalWeb(link.url);
          }}
        >
          <FaExternalLinkAlt /> {t("support.open")}
        </Button>
      </div>
    </div>
  );
}

// The author's funding links (their repository's FUNDING.yml) as QR codes to scan with a phone, each with an Open button for this device's browser.
export function FundingModal({
  t,
  name,
  links,
  closeModal,
}: {
  t: TFunc;
  name: string;
  links: Link[];
  closeModal?: () => void;
}) {
  return (
    <WideModalRoot closeModal={closeModal}>
      <div style={{ display: "grid", gap: 14 }}>
        <strong style={{ fontSize: "1.25em" }}>
          {t("appcard.support")}: {name}
        </strong>
        <span style={{ color: colors.muted }}>{t("appcard.supportScan")}</span>
        <Focusable style={{ display: "grid", gap: 14 }}>
          {links.slice(0, 3).map((link) => (
            <FundingRow key={link.url} t={t} link={link} closeModal={closeModal} />
          ))}
        </Focusable>
        <Button style={{ ...iconRow, margin: 0 }} onClick={() => closeModal?.()}>
          {t("settings.close")}
        </Button>
      </div>
    </WideModalRoot>
  );
}
