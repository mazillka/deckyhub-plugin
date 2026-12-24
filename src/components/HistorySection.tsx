import { DialogButtonPrimary as Button, Focusable, PanelSection, PanelSectionRow } from "@decky/ui";
import { useEffect, useState } from "react";
import { FaTrash } from "react-icons/fa";
import { clearInstallHistory, getInstallHistory, type HistoryEntry } from "../api";
import { useT } from "../i18n";
import { showError } from "../notify";
import { colors } from "../styles";
import { displayVersion } from "../version";
import { compactButtonStyle } from "../utils";
import { Card } from "./Card";
import { keepInView } from "./KeepInView";

// Only the newest are listed; history.py keeps 200.
const SHOWN = 30;

// What DeckyHub handed to Decky Loader, newest first (history.py). Facts only: a change Decky Loader never
// reported finished says so rather than being dropped or counted as done.
export function HistorySection() {
  const t = useT();
  const [entries, setEntries] = useState<HistoryEntry[]>([]);
  // Why the list couldn't be read: an empty one would say nothing was installed.
  const [problem, setProblem] = useState("");
  const refresh = () =>
    void getInstallHistory().then(
      ({ entries: found }) => {
        setEntries(found);
        setProblem("");
      },
      (error: unknown) => setProblem(String(error)),
    );
  const clear = () =>
    void clearInstallHistory().then(({ error }) => {
      if (error) showError(error);
      refresh();
    }, showError);
  useEffect(refresh, []);

  return (
    <Card>
      <PanelSection title={t("history.title")}>
        <PanelSectionRow>
          <span style={{ color: colors.muted }}>{t("history.note")}</span>
        </PanelSectionRow>
        {(problem || entries.length === 0) && (
          <PanelSectionRow>
            <span style={{ color: problem ? colors.warning : colors.muted }}>{problem || t("history.empty")}</span>
          </PanelSectionRow>
        )}
        {entries.slice(0, SHOWN).map((entry) => (
          <PanelSectionRow key={`${entry.at}/${entry.name}`}>
            <Focusable onActivate={() => {}} onFocus={keepInView} style={{ display: "grid", gap: 2, width: "100%" }}>
              <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                <strong>{entry.name}</strong>
                <strong style={{ whiteSpace: "nowrap" }}>{t(`history.${entry.action}`)}</strong>
              </div>
              <small style={{ color: colors.muted }}>
                {[entry.from, entry.to]
                  .filter(Boolean)
                  .map((v) => displayVersion(v!))
                  .join(" → ")}
                {entry.from || entry.to ? " · " : ""}
                {new Date(entry.at).toLocaleString()}
              </small>
              {!entry.finished && <small style={{ color: colors.muted }}>{t("history.unconfirmed")}</small>}
            </Focusable>
          </PanelSectionRow>
        ))}
        {entries.length > 0 && (
          <PanelSectionRow>
            <Button style={{ ...compactButtonStyle, marginBottom: 0 }} onClick={clear}>
              <FaTrash /> {t("history.clear")}
            </Button>
          </PanelSectionRow>
        )}
      </PanelSection>
    </Card>
  );
}
