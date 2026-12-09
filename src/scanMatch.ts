import type { Asset, VirusScan } from "./types";

// The report for this exact file: one for a ZIP since replaced under the same name
// (a different SHA-256) doesn't count.
export function scanFor(scans: Record<string, VirusScan>, asset: Asset | undefined): VirusScan | null {
  const scan = asset && scans[asset.url];
  if (!asset || !scan) return null;
  const validHash = (hash?: string) => /^[0-9a-f]{64}$/i.test(hash ?? "");
  if (!validHash(asset.sha256) || !validHash(scan.sha256)) return { ...scan, unverifiedMatch: true };
  return scan.sha256!.toLowerCase() === asset.sha256!.toLowerCase() ? scan : null;
}
