// Validate the documentation tree, not just the README numeric tables.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, mkdtempSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, extname, resolve, relative, sep, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const rootDocuments = ["README.md", "README.en.md", "DISCLAIMER.md", "DISCLAIMER.en.md", "CONTRACT.md", "CHANGELOG.md"];
const guides = ["API", "OPERATIONS", "DEVELOPMENT"];
const documents = [
  ...rootDocuments,
  "worker/README.md", "worker/README.en.md", "worker/CHANGELOG.md",
  ...readdirSync(resolve(root, "docs")).filter((name) => name.endsWith(".md")).map((name) => `docs/${name}`),
];
const read = (path) => readFileSync(resolve(root, path), "utf8");
const withoutCode = (text) => text.replace(/^```[^\n]*\n[\s\S]*?^```[^\n]*$/gm, "");

function headingIds(text) {
  const counts = new Map();
  const result = new Set();
  for (const match of withoutCode(text).matchAll(/^#{1,6}\s+(.+?)\s*#*\s*$/gm)) {
    const base = match[1]
      .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
      .replace(/<[^>]*>/g, "")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\p{M}_\-\s]/gu, "")
      .replace(/\s/g, "-");
    const count = counts.get(base) ?? 0;
    counts.set(base, count + 1);
    result.add(count === 0 ? base : `${base}-${count}`);
  }
  return result;
}

test("all local Markdown links and section anchors resolve", () => {
  for (const document of documents) {
    const source = resolve(root, document);
    for (const match of withoutCode(read(document)).matchAll(/\[[^\]\n]*\]\(([^)\n]+)\)/g)) {
      const href = match[1].trim().replace(/^<|>$/g, "");
      if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(href)) continue;
      const [pathname, fragment] = href.split("#", 2);
      const target = pathname ? resolve(dirname(source), decodeURIComponent(pathname)) : source;
      assert.ok(existsSync(target), `${document} links to missing ${href}`);
      if (fragment && extname(target) === ".md") {
        const ids = headingIds(readFileSync(target, "utf8"));
        assert.ok(ids.has(decodeURIComponent(fragment)), `${document} links to missing anchor ${href}`);
      }
    }
  }
});

test("all main guides have both languages and entry-point navigation", () => {
  for (const guide of guides) {
    const zh = read(`docs/${guide}.md`);
    const en = read(`docs/${guide}.en.md`);
    assert.ok(zh.includes(`(${guide}.en.md)`), `${guide} needs its English switch`);
    assert.ok(en.includes(`(${guide}.md)`), `${guide} needs its Chinese switch`);
    assert.ok(zh.includes("(../README.md)"));
    assert.ok(en.includes("(../README.en.md)"));
    for (const document of ["README.md", "worker/README.md"]) {
      assert.ok(read(document).includes(`docs/${guide}.md`), `${document} must link ${guide}`);
    }
    for (const document of ["README.en.md", "worker/README.en.md"]) {
      assert.ok(read(document).includes(`docs/${guide}.en.md`), `${document} must link ${guide}.en`);
    }
  }
});

test("packed documentation links resolve without shipping dependencies or secrets", () => {
  const cache = mkdtempSync(join(tmpdir(), "lingostack-pack-"));
  try {
    const output = execFileSync(process.platform === "win32" ? "npm.cmd" : "npm", [
      "pack", "--dry-run", "--json", "--ignore-scripts", "--offline", "--cache", cache,
    ], { cwd: root, encoding: "utf8", timeout: 30000 });
    const packed = new Set(JSON.parse(output)[0].files.map(({ path }) => path));
    for (const path of packed) {
      assert.doesNotMatch(path, /(?:^|\/)(?:node_modules|\.wrangler|\.git)(?:\/|$)/);
      assert.doesNotMatch(path, /(?:^|\/)(?:\.env[^/]*|\.dev\.vars(?!\.example$)[^/]*)$/);
    }
    for (const document of documents) {
      assert.ok(packed.has(document), `package omits document ${document}`);
      for (const match of withoutCode(read(document)).matchAll(/\[[^\]\n]*\]\(([^)\n]+)\)/g)) {
        const href = match[1].trim().replace(/^<|>$/g, "");
        if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(href)) continue;
        const pathname = href.split("#", 1)[0];
        const target = pathname ? relative(root, resolve(dirname(resolve(root, document)), decodeURIComponent(pathname))).split(sep).join("/") : document;
        assert.ok(packed.has(target), `${document} links to unpacked ${href}`);
      }
    }
  } finally {
    rmSync(cache, { recursive: true, force: true });
  }
});

test("JSON examples in current user guides are syntactically valid", () => {
  for (const document of documents.filter((name) => !/CHANGELOG|ANALYSIS/.test(name))) {
    for (const match of read(document).matchAll(/^```json\s*\n([\s\S]*?)^```/gm)) {
      assert.doesNotThrow(() => JSON.parse(match[1]), `${document} has invalid JSON example`);
    }
  }
});
