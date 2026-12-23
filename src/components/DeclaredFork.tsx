import { toaster } from "@decky/api";
import { DialogButtonPrimary as Button, Focusable, showModal } from "@decky/ui";
import { useEffect, useState, type CSSProperties } from "react";
import { FaPlus } from "react-icons/fa";
import { addCustomRepo, REGISTRY_UPDATED } from "../api";
import type { TFunc } from "../i18n/en";
import { colors } from "../styles";
import type { App } from "../types";
import { githubFetch, githubResponseError, log, modalButtonStyle } from "../utils";
import { keepInView } from "./KeepInView";
import { WideConfirmModal } from "./WideModal";

// Kept for the session: cards redraw often and GitHub limits requests. A failed check is asked again.
const checks = new Map<string, Promise<string | null>>();

// The repository's name when GitHub says it is a fork of `parent`, otherwise null.
export function forkOf(declared: string, parent: string) {
  const key = `${declared}|${parent}`.toLowerCase();
  let check = checks.get(key);
  if (!check) {
    check = (async () => {
      const response = await githubFetch(`https://api.github.com/repos/${declared}`);
      // No such repository: nothing to offer.
      if (response.status === 404) return null;
      if (!response.ok) throw await githubResponseError(response);
      const repo = await response.json();
      const origins = [repo?.parent?.full_name, repo?.source?.full_name];
      return origins.some((name) => name?.toLowerCase() === parent.toLowerCase()) ? (repo.full_name as string) : null;
    })();
    check.catch(() => checks.delete(key));
    checks.set(key, check);
  }
  return check;
}

// The installed copy names another repository: when GitHub says that one is a fork, offer to track it. Only a fork: a
// release ZIP often names an old address or a template, which says nothing about the copy. On a card this is the
// fork's own (see withForks); the Manage window (`explain`) also says when the check failed.
export function DeclaredFork({
  t,
  app,
  closeModal,
  explain,
  style,
}: {
  t: TFunc;
  app: App;
  closeModal?: () => void;
  explain?: boolean;
  style?: CSSProperties;
}) {
  const [fork, setFork] = useState<string | null>(null);
  // Said in the window: without it a rate limit would look like "no fork to offer".
  const [error, setError] = useState<string | null>(null);
  const declared = app.identityUnverified && (explain || app.untrackedForkOf) ? app.declaredRepo : null;
  const parent = app.untrackedForkOf ?? app.repo;

  useEffect(() => {
    setFork(null);
    setError(null);
    if (!declared) return;
    forkOf(declared, parent).then(setFork, (failure) => {
      log(`Fork check failed for ${declared}: ${failure}`);
      setError(failure instanceof Error ? failure.message : String(failure));
    });
  }, [declared, parent]);

  if (declared && error && explain)
    return (
      <span style={{ color: colors.caution }}>{t("appcard.forkCheckFailed", { repo: declared, parent, error })}</span>
    );
  if (!declared || !fork) return null;
  const track = async () => {
    try {
      await addCustomRepo(fork);
      window.dispatchEvent(new Event(REGISTRY_UPDATED));
      toaster.toast({ title: "DeckyHub", body: t("repos.addedToast", { repo: fork }) });
      closeModal?.();
    } catch (error) {
      log(`Couldn't track ${fork}: ${error}`);
      toaster.toast({ title: "DeckyHub", body: String(error) });
    }
  };
  const confirm = () =>
    showModal(
      <WideConfirmModal
        strTitle={t("appcard.trackForkTitle")}
        strDescription={t("appcard.trackForkBody", { repo: fork })}
        strOKButtonText={t("appcard.trackFork")}
        onOK={() => void track()}
      />,
    );
  return (
    <Focusable flow-children="down" onFocus={keepInView} style={{ display: "grid", gap: 8, ...style }}>
      <span style={{ color: colors.caution }}>{t("appcard.declaredFork", { repo: fork, parent })}</span>
      <Button style={modalButtonStyle} onClick={confirm}>
        <FaPlus /> {t("appcard.trackFork")}
      </Button>
    </Focusable>
  );
}
