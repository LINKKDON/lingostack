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
  // Ship runtime code plus the linked documentation tree, without local secrets or installed dependencies.
  assert.deepEqual(pkg.files, ["src", "README.md", "README.en.md", "CHANGELOG.md", "DISCLAIMER.md", "DISCLAIMER.en.md", "CONTRACT.md", "docs", "worker", "LICENSE", "assets", "NOTICE"]);
  assert.equal(pkg.repository.url, "git+https://github.com/LINKKDON/lingostack.git");
  assert.match(pkg.bugs.url, /\/issues$/u);
  assert.equal(pkg.license, "MIT");
  assert.ok(pkg.engines.node);
  assert.ok(pkg.magpie.name && pkg.magpie.summary.zh && pkg.magpie.summary.en);
  assert.match(pkg.magpie.summary.zh, /OpenAI Chat Completions/u);
  assert.doesNotMatch(pkg.magpie.summary.zh, /三种协议/u);
});

test("LingoStack branding, lockfile and Worker deployment name stay aligned", () => {
  const worker = JSON.parse(read("../worker/package.json"));
  const lock = JSON.parse(read("../worker/package-lock.json"));
  const wrangler = read("../worker/wrangler.jsonc");
  assert.equal(pkg.name, "lingostack");
  assert.equal(pkg.magpie.name, "译栈 · LingoStack");
  assert.equal(pkg.bugs.url, "https://github.com/LINKKDON/lingostack/issues");
  assert.equal(pkg.homepage, "https://github.com/LINKKDON/lingostack#readme");
  assert.equal(worker.name, "lingostack-worker");
  assert.equal(lock.name, worker.name);
  assert.equal(lock.packages[""].name, worker.name);
  assert.equal(lock.version, worker.version);
  assert.equal(lock.packages[""].version, worker.version);
  assert.match(wrangler, /"name"\s*:\s*"lingostack"/u);
  assert.match(read("../assets/icon.svg"), /aria-label="LingoStack"/u);
  for (const path of ["../DISCLAIMER.md", "../DISCLAIMER.en.md"]) {
    assert.match(read(path), /LingoStack/u);
  }
  // Brand changes must preserve the existing copyright and upstream notices.
  assert.equal(read("../LICENSE"), read("../worker/LICENSE"));
  assert.match(read("../LICENSE"), /Copyright \(c\) 2026 doubao-translate2api contributors/u);
  assert.match(read("../NOTICE"), /Copyright \(c\) 2026 cdredfox/u);
});

test("plugin and Worker report the same version", () => {
  // The two manifests describe one kernel; a split version number is how the
  // hand-maintained Worker drifted from the plugin in the first place.
  const worker = JSON.parse(read("../worker/package.json"));
  assert.equal(pkg.version, worker.version);
});
