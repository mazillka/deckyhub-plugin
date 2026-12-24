import type { App, Asset, VirusScan } from "./types";

// The report for this exact file: one for a ZIP since replaced under the same name
// (a different SHA-256) doesn't count.
export function scanFor(scans: Record<string, VirusScan>, asset: Asset | undefined): VirusScan | null {
  const scan = asset && scans[asset.url];
  if (!asset || !scan) return null;
  const validHash = (hash?: string) => /^[0-9a-f]{64}$/i.test(hash ?? "");
  if (!validHash(asset.sha256) || !validHash(scan.sha256)) return { ...scan, unverifiedMatch: true };
  return scan.sha256!.toLowerCase() === asset.sha256!.toLowerCase() ? scan : null;
}

// What a card says about its ZIP's scan: the report, null for none yet, or that the reports couldn't be read (null scans).
export const scanFacts = (
  scans: Record<string, VirusScan> | null,
  asset: Asset | undefined,
): Pick<App, "scan" | "scanUnavailable"> =>
  scans ? { scan: scanFor(scans, asset), scanUnavailable: false } : { scan: undefined, scanUnavailable: true };
