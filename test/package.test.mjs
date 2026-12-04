// Guards for the two things that live outside `src/` and can therefore drift
// without any test noticing: the manifest metadata (which magpie reads to list
// the plugin) and the icon, which is stored twice — as `assets/icon.svg` and as
// a base64 data URI inline in `package.json`.

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const pkg = JSON.parse(read("../package.json"));

test("the inline icon is byte-identical to assets/icon.svg", () => {
  const match = /^data:image\/svg\+xml;base64,(.+)$/u.exec(pkg.magpie.icon ?? "");
  assert.ok(match, "magpie.icon must be a base64 SVG data URI");
  assert.equal(Buffer.from(match[1], "base64").toString("utf8"), read("../assets/icon.svg"));
});

test("the manifest keeps what a github: install needs", () => {
  assert.equal(pkg.type, "module");
  assert.equal(pkg.main, "./src/index.mjs");
  assert.equal(pkg.exports["."], "./src/index.mjs");
  assert.equal(pkg.exports["./server"], "./src/index.mjs");
  // `files` must ship the code magpie loads and nothing it does not.
  assert.deepEqual(pkg.files, ["src", "README.md", "README.en.md", "CHANGELOG.md", "LICENSE", "assets", "NOTICE"]);
  assert.match(pkg.repository.url, /magpie-translate\.git$/u);
  assert.match(pkg.bugs.url, /\/issues$/u);
  assert.equal(pkg.license, "MIT");
  assert.ok(pkg.engines.node);
  assert.ok(pkg.magpie.name && pkg.magpie.summary.zh && pkg.magpie.summary.en);
  assert.match(pkg.magpie.summary.zh, /OpenAI Chat Completions/u);
  assert.doesNotMatch(pkg.magpie.summary.zh, /三种协议/u);
});

test("plugin and Worker report the same version", () => {
  // The two manifests describe one kernel; a split version number is how the
  // hand-maintained Worker drifted from the plugin in the first place.
  const worker = JSON.parse(read("../worker/package.json"));
  assert.equal(pkg.version, worker.version);
});
