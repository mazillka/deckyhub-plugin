import assert from "node:assert/strict";
import { test } from "node:test";
import { createSettingsDraft } from "../src/settingsDraft.ts";

const DEFAULTS = { githubToken: "", haptics: true, density: "default" };
const SAVED = { githubToken: "kept", haptics: true, density: "compact" };

test("a change made before the settings are read never saves the page's defaults", async () => {
  const written: (typeof SAVED)[] = [];
  const draft = createSettingsDraft(
    DEFAULTS,
    async () => SAVED,
    async (values) => (written.push(values), values),
  );
  const { shown, saved } = draft.change({ haptics: false });
  assert.equal(shown.haptics, false);
  await saved;
  assert.deepEqual(written, [{ ...SAVED, haptics: false }]);
});

test("nothing is saved while the settings can't be read, and the next change tries again", async () => {
  const written: (typeof SAVED)[] = [];
  let broken = true;
  const draft = createSettingsDraft(
    DEFAULTS,
    async () => {
      if (broken) throw new Error("backend away");
      return SAVED;
    },
    async (values) => (written.push(values), values),
  );
  await assert.rejects(draft.change({ haptics: false }).saved, /backend away/);
  assert.deepEqual(written, []);
  broken = false;
  await draft.change({ density: "roomy" }).saved;
  assert.deepEqual(written, [{ githubToken: "kept", haptics: false, density: "roomy" }]);
});

test("a slower, older save is told apart from the newest one", async () => {
  const answers: (() => void)[] = [];
  const draft = createSettingsDraft(
    DEFAULTS,
    async () => SAVED,
    (values) => new Promise<typeof SAVED>((resolve) => answers.push(() => resolve(values))),
  );
  await draft.load();
  const first = draft.change({ haptics: false }).saved;
  const second = draft.change({ density: "roomy" }).saved;
  await new Promise((resolve) => setTimeout(resolve));
  answers.reverse().forEach((answer) => answer());
  assert.equal((await first).newest, false);
  assert.deepEqual(await second, { values: { githubToken: "kept", haptics: false, density: "roomy" }, newest: true });
});
