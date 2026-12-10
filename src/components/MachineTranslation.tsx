import { DialogButtonPrimary as Button } from "@decky/ui";
import { FaLanguage } from "react-icons/fa";
import type { TFunc } from "../i18n/en";
import { useMachineTranslation } from "../machineTranslation";
import type { App } from "../types";
import { colors, modalButtonStyle } from "../utils";

// Marks a machine-translated text where there's no room for words (a card's description line).
export function MachineMark({ t }: { t: TFunc }) {
  const label = t("translation.machine");
  return <FaLanguage aria-label={label} title={label} style={{ verticalAlign: "-0.15em", marginRight: 4 }} />;
}

// An app's description as a card shows it: the machine translation, marked, when there is one.
export function ShownDescription({ app, t, fallback = "" }: { app: App; t: TFunc; fallback?: string }) {
  const translation = useMachineTranslation("descriptions", app.description);
  if (!translation) return <>{app.description || fallback}</>;
  return (
    <>
      <MachineMark t={t} />
      {translation}
    </>
  );
}

// Under a machine-translated text: says it is one, with a button back to the author's English.
export function TranslationNote({ t, original, onToggle }: { t: TFunc; original: boolean; onToggle: () => void }) {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 10, color: colors.dim, fontSize: 13 }}>
      <span>
        <MachineMark t={t} />
        {t("translation.machine")}
      </span>
      <Button style={{ ...modalButtonStyle, width: "auto", minHeight: 32, padding: "4px 12px" }} onClick={onToggle}>
        {t(original ? "translation.showTranslation" : "translation.showOriginal")}
      </Button>
    </div>
  );
}
