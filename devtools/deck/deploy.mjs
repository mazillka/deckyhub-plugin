// Builds this checkout's DeckyHub, serves the ZIP from this computer and has
// Decky Loader on the Deck install it, confirming Decky's own dialog.
//   DECK=192.168.1.209:8081 node devtools/deck/deploy.mjs
// The ZIP's version gets a "-dev.<time>" suffix so the Deck shows which build runs
// (or DECKYHUB_VERSION=3.0.0-rc.13 for one without).
// DECKYHUB_ZIP=<path> installs a published release ZIP exactly as it is, without building
// (DECKYHUB_VERSION must then be the version inside it): "test the real ZIP".
import { execSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createSocket } from "node:dgram";
import { lookup } from "node:dns/promises";
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect, DECK, DECKY_PLUGINS, goTo, quote, resetFocus, sleep, TARGETS, waitFor } from "./cdp.mjs";

const root = new URL("../../", import.meta.url).pathname.replace(/^\/(\w:)/, "$1");
// Rollup through Node itself: pnpm's shell shim isn't on every PATH.
const published = process.env.DECKYHUB_ZIP;
if (published && !process.env.DECKYHUB_VERSION)
  throw new Error("Set DECKYHUB_VERSION to the version inside DECKYHUB_ZIP");
if (!published)
  execSync(`"${process.execPath}" node_modules/rollup/dist/bin/rollup -c`, { cwd: root, stdio: "inherit" });

const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
// DECKYHUB_VERSION sets it exactly (say, for screenshots that shouldn't show "-dev").
const version =
  process.env.DECKYHUB_VERSION ?? `${pkg.version}-dev.${new Date().toISOString().replace(/\D/g, "").slice(4, 12)}`;
const stage = join(tmpdir(), "deckyhub-deck-deploy");
if (!published) {
  rmSync(stage, { recursive: true, force: true });
  mkdirSync(join(stage, "DeckyHub", "dist"), { recursive: true });
  // index.js and the per-language chunks it imports, like release.yml (no source maps).
  for (const file of readdirSync(join(root, "dist")).filter((name) => name.endsWith(".js")))
    cpSync(join(root, "dist", file), join(stage, "DeckyHub", "dist", file));
  for (const file of ["LICENSE.md", "THIRD_PARTY_NOTICES.md", "main.py", "plugin.json"])
    cpSync(join(root, file), join(stage, "DeckyHub", file));
  cpSync(join(root, "py_modules"), join(stage, "DeckyHub", "py_modules"), {
    recursive: true,
    filter: (path) => !path.includes("__pycache__"),
  });
  execSync(`python devtools/package-remote.py "${join(stage, "DeckyHub")}"`, { cwd: root, stdio: "inherit" });
  writeFileSync(join(stage, "DeckyHub", "package.json"), JSON.stringify({ ...pkg, version }, null, 2));
  execSync(`python -c "import shutil; shutil.make_archive('DeckyHub', 'zip', '.', 'DeckyHub')"`, { cwd: stage });
}
const zip = readFileSync(published ?? join(stage, "DeckyHub.zip"));
const sha256 = createHash("sha256").update(zip).digest("hex");

// This computer's address on the Deck's network: the one a socket to it would use.
const deckHost = DECK.split(":")[0];
const { address: deckAddress } = await lookup(deckHost, { family: 4 });
const localAddress = await new Promise((resolve, reject) => {
  const socket = createSocket("udp4");
  socket.connect(9, deckAddress, () => {
    resolve(socket.address().address);
    socket.close();
  });
  socket.on("error", reject);
});

const server = createServer((request, response) => {
  response.writeHead(request.url === "/DeckyHub.zip" ? 200 : 404, { "Content-Type": "application/zip" });
  response.end(request.url === "/DeckyHub.zip" ? zip : undefined);
}).listen(0, localAddress);
await new Promise((resolve) => server.once("listening", resolve));
const url = `http://${localAddress}:${server.address().port}/DeckyHub.zip`;

const shared = await connect(TARGETS.shared);
const main = await connect(TARGETS.main);
const startPath = await shared.eval("location.pathname.slice('/routes'.length)");
const running = await shared.eval(
  `${DECKY_PLUGINS}.then((plugins) => plugins.find((plugin) => plugin.name === "DeckyHub")?.version ?? null)`,
);
try {
  await shared.eval(
    `SteamUIStore.WindowStore.GamepadUIMainWindowInstance.MenuStore.CloseSideMenus(); DeckyBackend.call("utilities/install_plugin", ${quote(url)}, "DeckyHub", ${quote(version)}, "${sha256}", 2).then(() => true)`,
  );
  // Decky asks "…update DeckyHub to version <version>?" on the main screen. Press
  // Update in that dialog only: other windows (a plugin's Manage) have Update buttons too.
  await waitFor(
    main,
    `(() => {
    // The dialog for this version that still waits for an answer (an earlier, broken
    // attempt can leave one behind, stuck mid-update).
    const button = [...document.querySelectorAll("[class*=ConfirmDialog]")]
      .filter((el) => el.textContent.includes(${quote(version)}) && /DeckyHub/.test(el.textContent))
      .flatMap((el) => [...el.querySelectorAll("button, .DialogButton")])
      .find((el) => el.textContent.trim() === "Update");
    button?.click();
    return !!button;
  })()`,
  );
  // Reinstalling the version already running: the check below passes at once, so
  // first give Decky time to swap the files and reload DeckyHub.
  if (running === version) await sleep(15000);
  await waitFor(
    shared,
    `${DECKY_PLUGINS}.then((plugins) => plugins.some((plugin) => plugin.name === "DeckyHub" && plugin.version === ${quote(version)}))`,
    60000,
  );
  await resetFocus(shared, startPath);
  console.log(`DeckyHub ${version} is running on ${deckHost}`);
} finally {
  shared.close();
  main.close();
  server.close();
}
