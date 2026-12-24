import type { ReactNode } from "react";
import { toaster } from "@decky/api";
import { Focusable, showModal } from "@decky/ui";
import { WideConfirmModal } from "./WideModal";
import type { TFunc } from "../i18n/en";
import { isAuditWarning, type Asset } from "../types";
import { keepInView } from "./KeepInView";
import { deckyNameOf, getDeckyBackend, installDeckyPlugin, needsFreshInstall } from "../utils";
import { VirusScanReport } from "./VirusScanReport";
import { RootBadge, WarningBadge } from "./AppBadges";
import { colors } from "../styles";
import { displayVersion } from "../version";

// What a confirmation is about to install, the GitHub repository it comes from, and whether the registry's audit
// covers this version: without it, showing no warnings would read as none found.
export type InstallSource = { name: string; version: string; repo: string; audited: boolean };

// Every install, update or reinstall of a third-party plugin first says
// DeckyHub doesn't vouch for it; resolves true once the user accepts.
export function confirmPluginInstall(
  t: TFunc,
  title: string,
  okLabel: string,
  {
    note,
    asset,
    warnings = [],
    root = false,
    prerelease = false,
    sources = [],
  }: {
    note?: string;
    asset?: Asset;
    warnings?: string[];
    root?: boolean;
    prerelease?: boolean;
    sources?: InstallSource[];
  } = {},
): Promise<boolean> {
  // Each block is focusable so the D-pad scrolls through all of it, like VirusScanReport.
  const block = (content: ReactNode, key?: string) => (
    <Focusable key={key} onActivate={() => {}} onFocus={keepInView}>
      {content}
    </Focusable>
  );
  const description = (
    <Focusable flow-children="down">
      {block(<span style={{ color: colors.danger }}>{t("install.disclaimer")}</span>)}
      {sources.map((source) =>
        block(
          <p style={{ overflowWrap: "anywhere" }}>
            <strong>
              {t("install.source", { name: source.name, version: displayVersion(source.version), repo: source.repo })}
            </strong>
            {!source.audited && (
              <>
                <br />
                <span style={{ color: colors.warning }}>{t("restore.noAudit")}</span>
              </>
            )}
          </p>,
          `${source.repo} ${source.version}`,
        ),
      )}
      {note && block(<p>{note}</p>)}
      {asset && !asset.sha256 && block(<p style={{ color: colors.warning }}>{t("install.noHash")}</p>)}
      {warnings.filter(isAuditWarning).map((warning) =>
        block(
          <p>
            <WarningBadge t={t} warning={warning} /> {t(`appcard.warning.${warning}.hint`)}
          </p>,
          warning,
        ),
      )}
      {root &&
        block(
          <p>
            <RootBadge t={t} /> {t("appcard.runsAsRootHint")}
          </p>,
          "root",
        )}
      {prerelease &&
        block(
          <p>
            <strong>{t("appcard.channelPrerelease")}</strong> {t("install.prerelease")}
          </p>,
          "prerelease",
        )}
      {asset && <VirusScanReport t={t} asset={asset} showExternalActions={false} />}
    </Focusable>
  );
  return new Promise((resolve) =>
    showModal(
      <WideConfirmModal
        strTitle={title}
        strDescription={description}
        strOKButtonText={okLabel}
        onOK={() => resolve(true)}
        onCancel={() => resolve(false)}
      />,
    ),
  );
}

// Hands one release to Decky Loader's installer, shared by this window and the
// card's quick Install/Update. installDeckyPlugin() uninstalls fresh-install
// plugins first, before Decky's own dialog appears, so cancelling that dialog
// would leave the plugin uninstalled — say so before starting.
export function startPluginInstall(
  t: TFunc,
  appName: string,
  repo: string,
  asset: Asset,
  tag: string,
  action: { name: string; type: 0 | 1 | 2 | 3 },
  label: string,
  onStarted: (() => void) | undefined,
  warnings: string[],
  { audited, ...facts }: { audited: boolean; root?: boolean; prerelease?: boolean; note?: string },
): Promise<void> {
  if (!getDeckyBackend()) {
    toaster.toast({ title: "DeckyHub", body: t("settings.selfUpdateUnavailable") });
    return Promise.resolve();
  }
  // Settles once Decky has the request (its own dialog is up) or it failed.
  const start = async () => {
    const name = await deckyNameOf(repo, action.name);
    const request = installDeckyPlugin(asset, repo, name, tag, action.type).then(
      () => undefined,
      (error: unknown) => void toaster.toast({ title: "DeckyHub", body: String(error) }),
    );
    onStarted?.();
    return request;
  };
  const note =
    [
      needsFreshInstall(action.name, action.type) ? t("appcard.freshInstallDescription", { name: appName }) : "",
      facts.note ?? "",
    ]
      .filter(Boolean)
      .join("\n\n") || undefined;
  const sources = [{ name: appName, version: tag, repo, audited }];
  return confirmPluginInstall(t, `${label}?`, label, { ...facts, note, asset, warnings, sources }).then((accepted) =>
    accepted ? start() : undefined,
  );
}
