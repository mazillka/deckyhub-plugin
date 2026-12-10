import assert from "node:assert/strict";
import { test } from "node:test";
import { videosOf } from "../src/videos.ts";

const good = { title: "Setup", channel: "Some Channel", url: "https://youtu.be/abc" };

test("a plugin's videos are found by repo, whatever the case", () => {
  assert.deepEqual(videosOf({ "Owner/Plugin": [good] }, "owner/plugin"), [good]);
  assert.deepEqual(videosOf({ "o/other": [good] }, "owner/plugin"), []);
  assert.deepEqual(videosOf(null, "owner/plugin"), []);
});

test("only YouTube links with all three fields are kept, at most five", () => {
  const all = {
    "o/p": [
      { ...good, url: "https://example.com/v" },
      { ...good, url: "http://youtu.be/abc" },
      { ...good, title: "" },
      null,
      "text",
      ...Array.from({ length: 7 }, (_, n) => ({ ...good, url: `https://www.youtube.com/watch?v=${n}` })),
    ],
  };
  const kept = videosOf(all, "o/p");
  assert.equal(kept.length, 5);
  assert.ok(kept.every((video) => video.url.startsWith("https://www.youtube.com/")));
  assert.deepEqual(videosOf({ "o/p": "nope" }, "o/p"), []);
});
