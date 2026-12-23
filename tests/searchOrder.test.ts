import assert from "node:assert/strict";
import { test } from "node:test";
import { nameMatchesFirst, repoFromQuery } from "../src/sorting.ts";

test("repos named after the query come first, in GitHub's order", () => {
  const repos = [
    { full_name: "owner/SimpleDeckyTDP" },
    { full_name: "owner/FSR4Injector-Deck" },
    { full_name: "owner/decky-lsfg" },
    { full_name: "owner/FSR4Injector" },
  ];
  assert.deepEqual(
    nameMatchesFirst(repos, "fsr4").map((repo) => repo.full_name.split("/")[1]),
    ["FSR4Injector-Deck", "FSR4Injector", "SimpleDeckyTDP", "decky-lsfg"],
  );
});

test("every word must be in the name, punctuation ignored", () => {
  const repos = [{ full_name: "owner/deck-tools" }, { full_name: "owner/power-tools-deck" }];
  assert.deepEqual(
    nameMatchesFirst(repos, "Power Tools").map((repo) => repo.full_name.split("/")[1]),
    ["power-tools-deck", "deck-tools"],
  );
  assert.deepEqual(
    nameMatchesFirst(repos, "  ").map((repo) => repo.full_name.split("/")[1]),
    ["deck-tools", "power-tools-deck"],
  );
});

test("a search for owner/name or a GitHub address names that repository", () => {
  for (const query of [
    "beallio/SDH-CssLoader",
    " https://github.com/beallio/SDH-CssLoader ",
    "github.com/beallio/SDH-CssLoader.git",
    "https://www.github.com/beallio/SDH-CssLoader/releases",
  ])
    assert.equal(repoFromQuery(query), "beallio/SDH-CssLoader", query);
  for (const query of ["beallio", "css loader", "https://example.com/a/b", "a/b c", "github.com/beallio"])
    assert.equal(repoFromQuery(query), null, query);
});
