import assert from "node:assert/strict";
import { test, mock } from "node:test";
import { registerHooks } from "node:module";

// @decky/api only loads inside Decky Loader, so the toaster and callables are stubbed.
const api = "export const toaster = { toast() {} }; export const callable = () => async () => undefined;";
registerHooks({
  resolve: (specifier, context, next) =>
    specifier === "@decky/api" ? { url: `data:text/javascript,${api}`, shortCircuit: true } : next(specifier, context),
});
const { traceDeckyInstall, isInstalling } = await import("../src/deckyInstallEvents");

const listeners = new Map<string, (...args: unknown[]) => void>();
globalThis.window = {
  setTimeout: (...args: Parameters<typeof setTimeout>) => setTimeout(...args),
  clearTimeout: (id: number) => clearTimeout(id),
  DeckyBackend: {
    call: async () => undefined,
    addEventListener: (event: string, listener: (...args: unknown[]) => void) => listeners.set(event, listener),
    removeEventListener: (event: string) => listeners.delete(event),
  },
} as never;

// The Rust fork sends nothing while its root password box is open.
test("a root plugin's password prompt doesn't count as a stalled install", () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  traceDeckyInstall("PowerTools");
  listeners.get("loader/plugin_download_start")!("PowerTools");
  listeners.get("loader/root_plugin_install_prompt")!("PowerTools", "1.0.0", "id", 2, "github.com", 300);
  mock.timers.tick(300_000);
  assert.ok(isInstalling("PowerTools"));
  assert.ok(listeners.has("loader/plugin_download_finish"));
  mock.timers.reset();
});

// Official Decky Loader never sends the root prompt event, so its stall timers stay as they were.
test("without a password prompt a quiet install still counts as stalled", () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  traceDeckyInstall("CssLoader");
  listeners.get("loader/plugin_download_start")!("CssLoader");
  mock.timers.tick(44_999);
  assert.ok(isInstalling("CssLoader"));
  mock.timers.tick(1);
  assert.ok(!isInstalling("CssLoader"));
  mock.timers.reset();
});
