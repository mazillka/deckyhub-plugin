import { useEffect, useState } from "react";
import { useTextLocale } from "./i18n";
import { fetchTranslations } from "./registryData";
import { textKey } from "./textKey";

// The machine translation of text (an app's description, or a release's body exactly as
// releases.json has it) into the user's language, or null: English UI, translations turned
// off in Settings, or none made yet. Readers label it and keep the English one tap away.
export function useMachineTranslation(kind: "descriptions" | "notes", text: string | undefined): string | null {
  const locale = useTextLocale();
  const [found, setFound] = useState<{ locale: string; text: string; translation: string | null } | null>(null);
  useEffect(() => {
    if (!locale || !text?.trim()) return;
    let alive = true;
    void Promise.all([fetchTranslations(locale, kind), textKey(text)])
      .then(([texts, key]) => {
        const translation = texts?.[key];
        if (alive) setFound({ locale, text, translation: typeof translation === "string" ? translation : null });
      })
      .catch(() => undefined); // keep the English
    return () => {
      alive = false;
    };
  }, [locale, kind, text]);
  return locale && found?.locale === locale && found.text === text ? found.translation : null;
}
