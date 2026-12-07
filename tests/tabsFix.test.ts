import assert from "node:assert/strict";
import { test } from "node:test";
import { installTabsFix, tidyStrip } from "../src/tabsFix.ts";

// Decky Loader's TabsHook.render (frontend/src/tabs-hook.tsx) as it ships.
class DeckyHook {
  tabs: any[] = [];
  add(tab: any) {
    this.tabs.push(tab);
  }
  removeById(id: number) {
    this.tabs = this.tabs.filter((tab) => tab.id !== id);
  }
  render(strip: any[], visible: boolean) {
    const decky = strip.reduce((n: number, tab: any) => (tab.decky ? n + 1 : n), 0);
    if (decky == this.tabs.length) return void strip.forEach((tab) => tab.decky && (tab.initialVisibility = visible));
    for (const { title, icon, content, id } of this.tabs)
      strip.push({ key: id, title, tab: icon, decky: true, panel: { wrapped: content }, initialVisibility: visible });
  }
}

// A hook of its own class each time: the fix patches the class's prototype, as it does Decky's.
const fresh = () => new (class extends DeckyHook {})();

const DECKY = { id: 999, title: "Decky", content: "decky panel" };
const HUB = { id: 0x444855, title: "DeckyHub", content: "hub panel" };
const names = (strip: any[]) => strip.filter((tab) => tab.decky).map((tab) => tab.title);

test("without the fix, a tab added after the first render repeats Decky's tabs on every render", () => {
  const hook = fresh();
  const strip: any[] = [{ key: 1, title: "Notifications" }];
  hook.add(DECKY);
  hook.render(strip, true);
  hook.add(HUB);
  hook.render(strip, true);
  hook.render(strip, true);
  assert.equal(names(strip).length, 5);
});

test("with the fix, the same sequence keeps one tab of each however often it renders", () => {
  const hook = fresh();
  installTabsFix(hook as any, HUB.id);
  const strip: any[] = [{ key: 1, title: "Notifications" }];
  hook.add(DECKY);
  hook.render(strip, true);
  hook.add(HUB);
  for (let i = 0; i < 4; i++) hook.render(strip, true);
  assert.deepEqual(names(strip).sort(), ["Decky", "DeckyHub"]);
  assert.equal(strip[0].title, "Notifications");
  assert.deepEqual(strip.find((tab) => tab.key === HUB.id).panel, { wrapped: "hub panel" });
});

test("a tab another plugin's wrapper adds is left alone, with the wrapper installed before or after", () => {
  for (const order of ["before", "after"]) {
    const hook = fresh();
    const adapter = (inner: any) =>
      function (this: any, strip: any[], visible: boolean) {
        inner.call(this, strip, visible);
        if (!strip.some((tab) => tab.key === 7)) strip.push({ key: 7, title: "Panel", decky: true, panel: "p" });
      };
    if (order === "before") (hook as any).render = adapter(DeckyHook.prototype.render);
    const restore = installTabsFix(hook as any, HUB.id);
    if (order === "after") (hook as any).render = adapter((hook as any).render);
    const strip: any[] = [];
    hook.add(DECKY);
    hook.render(strip, true);
    hook.add(HUB);
    for (let i = 0; i < 3; i++) hook.render(strip, true);
    assert.deepEqual(names(strip).sort(), ["Decky", "DeckyHub", "Panel"], order);
    restore();
    hook.render(strip, true);
    assert.ok(names(strip).includes("Panel"), order);
  }
});

test("after DeckyHub reloads, its one tab in the strip shows the new panel", () => {
  const hook = fresh();
  installTabsFix(hook as any, HUB.id);
  const strip: any[] = [];
  hook.add(DECKY);
  hook.add(HUB);
  hook.render(strip, true);
  hook.removeById(HUB.id);
  hook.add({ ...HUB, content: "new panel" });
  hook.render(strip, true);
  const mine = strip.filter((tab) => tab.key === HUB.id);
  assert.equal(mine.length, 1);
  assert.deepEqual(mine[0].panel, { wrapped: "new panel" }, "built by Decky, in its own wrapper");
});

test("a tab strip handed in already holding every tab comes back unchanged (Panel de Control checks this before it adds its tab)", () => {
  const hook = fresh();
  installTabsFix(hook as any, HUB.id);
  hook.add(DECKY);
  hook.add(HUB);
  const strip: any[] = [{ key: "native" }, ...hook.tabs.map((tab) => ({ decky: true, key: tab.id, panel: {} }))];
  const before = [...strip];
  hook.render(strip, false);
  assert.equal(strip.length, before.length);
  assert.ok(strip.every((tab, index) => tab === before[index]));
});

test("it leaves a hook of an unexpected shape alone and can be taken off again", () => {
  for (const odd of [undefined, {}, { render: 1 }]) installTabsFix(odd as any, HUB.id);
  const hook = fresh();
  const prototype = Object.getPrototypeOf(hook);
  const restore = installTabsFix(hook as any, HUB.id);
  // Patched on the prototype: the hook itself has no render() of its own, so a plugin that checks for one finds none.
  assert.ok(!Object.prototype.hasOwnProperty.call(hook, "render"));
  assert.ok(Object.prototype.hasOwnProperty.call(prototype, "render"));
  restore();
  assert.ok(!Object.prototype.hasOwnProperty.call(prototype, "render"));
});

// Decky 4's TabsHook render (frontend/src/hooks/tabs.tsx, v4.0.0-pre2): it fills the strip, which Steam keeps
// between renders, and wraps each tab's content in <ErrorBoundary><QuickAccessVisibleStateProvider>.
function decky4Render(strip: any[], tabs: { id: number; content: unknown }[]) {
  const decky = strip.reduce((n: number, tab: any) => (tab.decky ? n + 1 : n), 0);
  if (decky == tabs.length) return;
  for (const { id, content } of tabs)
    strip.push({ key: id, decky: true, panel: { props: { children: { props: { children: content } } } } });
}
const keys = (strip: any[]) => strip.filter((tab) => tab.decky).map((tab) => tab.key);

test("Decky 4: a tab removed and added again grows the strip on every render, without the fix", () => {
  const strip: any[] = [{ key: 1 }];
  let tabs = [DECKY, HUB];
  decky4Render(strip, tabs);
  tabs = [DECKY]; // DeckyHub reloads: out...
  decky4Render(strip, tabs);
  tabs = [DECKY, HUB]; // ...and back in
  for (let i = 0; i < 3; i++) decky4Render(strip, tabs);
  assert.equal(keys(strip).length, 9);
});

test("Decky 4: tidying before each render keeps one current copy of each tab", () => {
  const strip: any[] = [{ key: 1 }];
  const render = (tabs: { id: number; content: unknown }[]) => (tidyStrip(strip, tabs), decky4Render(strip, tabs));
  render([DECKY, HUB]);
  render([DECKY]);
  const reloaded = { ...HUB, content: "new hub panel" };
  for (let i = 0; i < 3; i++) render([DECKY, reloaded]);
  assert.deepEqual(keys(strip), [DECKY.id, HUB.id]);
  assert.equal(strip[0].key, 1, "Steam's own tabs stay first and untouched");
  assert.equal(strip.at(-1).panel.props.children.props.children, "new hub panel");
});

test("Decky 4: a strip that already matches is left as it is", () => {
  const strip: any[] = [{ key: 1 }];
  decky4Render(strip, [DECKY, HUB]);
  const before = [...strip];
  assert.equal(tidyStrip(strip, [DECKY, HUB]), false);
  assert.deepEqual(strip, before);
  assert.ok(strip.every((tab, i) => tab === before[i]));
});

test("Decky 4: content swapped without a render in between is rebuilt", () => {
  const strip: any[] = [{ key: 1 }];
  decky4Render(strip, [DECKY, HUB]);
  assert.equal(tidyStrip(strip, [DECKY, { ...HUB, content: "other" }]), true);
  assert.deepEqual(keys(strip), []);
});
