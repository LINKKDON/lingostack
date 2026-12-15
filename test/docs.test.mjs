// README tables and user-facing contracts must stay aligned with the executable limits.
// The four READMEs are the entry point for both deployment shapes and languages.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { LIMITS, DOUBAO_MODELS } from "../src/limits.mjs";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const docs = {
  rootZh: read("../README.md"),
  rootEn: read("../README.en.md"),
  workerZh: read("../worker/README.md"),
  workerEn: read("../worker/README.en.md"),
};
const num = (value) => value.toLocaleString("en-US");
const kib = (bytes) => `${num(bytes / 1024)} KiB`;

function assertContainsAll(document, fragments, label) {
  for (const fragment of fragments) {
    assert.ok(document.includes(fragment), `${label} is missing or has drifted: ${fragment}`);
  }
}

test("root README limit tables follow src/limits.mjs", () => {
  assertContainsAll(docs.rootZh, [
    `| HTTP 请求体 | ${LIMITS.pluginBodyBytes / 1024 / 1024} MiB | ${kib(LIMITS.workerBodyBytes)} |`,
    `| 豆包正文总长 | ${num(LIMITS.totalChars)} 字符 | ${num(LIMITS.totalChars)} 字符 |`,
    `| Hy 正文总长 | ${num(LIMITS.hyTotalChars)} 字符 | ${num(LIMITS.hyTotalChars)} 字符 |`,
    `| 单翻译单元 | ${num(LIMITS.unitChars)} 字符 | ${num(LIMITS.unitChars)} 字符 |`,
    `| 豆包翻译单元数 | ${num(LIMITS.units)} | ${num(LIMITS.units)} |`,
    `| 豆包批次 | 最多 ${LIMITS.batches} 批；每批 ≤ ${LIMITS.batchSize} 单元且 ≤ ${num(LIMITS.batchChars)} 字符 | 最多 ${LIMITS.batches} 批；每批 ≤ ${LIMITS.batchSize} 单元且 ≤ ${num(LIMITS.batchChars)} 字符 |`,
    `| Hy 上游单次原始响应 | ${kib(LIMITS.upstreamResponseBytes)} | ${kib(LIMITS.upstreamResponseBytes)} |`,
    `| Hy 最终译文（UTF-8） | ${kib(LIMITS.hyResponseBytes)} | ${kib(LIMITS.hyResponseBytes)} |`,
    `| 豆包最终译文（UTF-8） | 未设此字节上限 | ${kib(LIMITS.workerResponseBytes)} |`,
  ], "README.md limit table");
});

test("English root README limit tables follow src/limits.mjs", () => {
  assertContainsAll(docs.rootEn, [
    `| HTTP request body | ${LIMITS.pluginBodyBytes / 1024 / 1024} MiB | ${kib(LIMITS.workerBodyBytes)} |`,
    `| Doubao total text | ${num(LIMITS.totalChars)} chars | ${num(LIMITS.totalChars)} chars |`,
    `| Hy total text | ${num(LIMITS.hyTotalChars)} chars | ${num(LIMITS.hyTotalChars)} chars |`,
    `| Single translation unit | ${num(LIMITS.unitChars)} chars | ${num(LIMITS.unitChars)} chars |`,
    `| Doubao translation units | ${num(LIMITS.units)} | ${num(LIMITS.units)} |`,
    `| Doubao batches | At most ${LIMITS.batches}; each ≤ ${LIMITS.batchSize} units and ≤ ${num(LIMITS.batchChars)} chars | At most ${LIMITS.batches}; each ≤ ${LIMITS.batchSize} units and ≤ ${num(LIMITS.batchChars)} chars |`,
    `| Hy raw bytes per upstream response | ${kib(LIMITS.upstreamResponseBytes)} | ${kib(LIMITS.upstreamResponseBytes)} |`,
    `| Hy final translated text (UTF-8) | ${kib(LIMITS.hyResponseBytes)} | ${kib(LIMITS.hyResponseBytes)} |`,
    `| Doubao final translated text (UTF-8) | No byte cap | ${kib(LIMITS.workerResponseBytes)} |`,
  ], "README.en.md limit table");
});

test("Worker README limit tables follow src/limits.mjs", () => {
  assertContainsAll(docs.workerZh, [
    `| HTTP 请求体 | ${kib(LIMITS.workerBodyBytes)} | ${kib(LIMITS.workerBodyBytes)} |`,
    `| 正文字符总长 | ${num(LIMITS.totalChars)} | ${num(LIMITS.hyTotalChars)} |`,
    `| 单翻译单元 | ${num(LIMITS.unitChars)} | ${num(LIMITS.hyUnitChars)} |`,
    `| 翻译单元数 | 最多 ${num(LIMITS.units)} | 最多 ${num(LIMITS.units)}（分 ${LIMITS.batches} 批，每批最多 ${LIMITS.batchSize}） |`,
    `| 上游批次 | 最多 ${LIMITS.batches}；每批 ≤ ${LIMITS.batchSize} 单元且 ≤ ${num(LIMITS.batchChars)} 字符 | 最多 ${LIMITS.batches}；每批 ≤ ${LIMITS.batchSize} 单元且 ≤ ${num(LIMITS.batchChars)} 字符 |`,
    `| 上游单次响应原始字节 | ${kib(LIMITS.upstreamResponseBytes)} | ${kib(LIMITS.upstreamResponseBytes)} |`,
    `| 最终译文 UTF-8 字节 | ${kib(LIMITS.workerResponseBytes)} | ${kib(LIMITS.hyResponseBytes)} |`,
  ], "worker/README.md limit table");
  assertContainsAll(docs.workerEn, [
    `| HTTP request body | ${kib(LIMITS.workerBodyBytes)} | ${kib(LIMITS.workerBodyBytes)} |`,
    `| Total text | ${num(LIMITS.totalChars)} chars | ${num(LIMITS.hyTotalChars)} chars |`,
    `| Single translation unit | ${num(LIMITS.unitChars)} chars | ${num(LIMITS.hyUnitChars)} chars |`,
    `| Translation units | Up to ${num(LIMITS.units)} | Up to ${num(LIMITS.units)} (${LIMITS.batches} batches of at most ${LIMITS.batchSize}) |`,
    `| Upstream batches | Up to ${LIMITS.batches}; ≤ ${LIMITS.batchSize} units and ≤ ${num(LIMITS.batchChars)} chars per batch | Up to ${LIMITS.batches}; ≤ ${LIMITS.batchSize} units and ≤ ${num(LIMITS.batchChars)} chars per batch |`,
    `| Raw bytes per upstream response | ${kib(LIMITS.upstreamResponseBytes)} | ${kib(LIMITS.upstreamResponseBytes)} |`,
    `| Final translated text (UTF-8) | ${kib(LIMITS.workerResponseBytes)} | ${kib(LIMITS.hyResponseBytes)} |`,
  ], "worker/README.en.md limit table");
});

test("each README links to the other three documents near its title", () => {
  const links = {
    rootZh: ["(README.en.md)", "(worker/README.md)", "(worker/README.en.md)"],
    rootEn: ["(README.md)", "(worker/README.md)", "(worker/README.en.md)"],
    workerZh: ["(README.en.md)", "(../README.md)", "(../README.en.md)"],
    workerEn: ["(README.md)", "(../README.md)", "(../README.en.md)"],
  };
  for (const [name, fragments] of Object.entries(links)) {
    const intro = docs[name].split("---", 1)[0];
    assertContainsAll(intro, fragments, `${name} top links`);
  }
});

test("model names and provider attribution stay consistent", () => {
  assert.equal(DOUBAO_MODELS.length, 3);
  const doubaoIds = DOUBAO_MODELS.map(({ id }) => `\`${id}\``);
  for (const [name, document] of Object.entries(docs)) {
    assertContainsAll(document, [...doubaoIds, "`hy-translation`"], `${name} model catalogue`);
    assertContainsAll(document, [
      "https://github.com/mu-zi-lee/magpie-doubao-translate",
      "https://github.com/yetone/magpie",
      "https://github.com/cdredfox/magpie-hy-translate",
    ], `${name} credits`);
  }
});

test("READMEs present the current project identity and canonical model without rebranding history", () => {
  assert.equal(DOUBAO_MODELS[0].id, "doubao-translation");
  assert.equal(DOUBAO_MODELS[0].name, "Doubao Translation");
  for (const [name, document] of Object.entries(docs)) {
    assert.doesNotMatch(document, /新品牌|品牌更名|更名|改名|rebrand|renam(?:e|ing)|new brand|github:LINKKDON\/magpie-translate/i, name);
    assert.doesNotMatch(document, /doubao-ai-translation|Doubao AI Translation/i, name);
    assert.ok(document.includes("译栈 · LingoStack"), name);
  }
});

test("all documents describe the actual protocol and Hy context behavior", () => {
  for (const [name, document] of Object.entries(docs)) {
    assert.ok(document.includes("/v1/chat/completions"), `${name} must document Chat Completions`);
    assert.ok(/subtitle-context/.test(document), `${name} must describe subtitle-context support`);
    assert.ok(/Hy[^\n]*(?:不提供|不做|不拼接|does not|not stitch|not implement)/i.test(document), `${name} must clarify that Hy does not stitch subtitle context`);
  }
});

test("Hy concurrency default and cap in the docs and Worker config follow src/limits.mjs", () => {
  const d = LIMITS.hyDefaultConcurrency;
  const cap = LIMITS.hyInflight;
  assert.ok(d <= cap, "the Hy default must not exceed the process-wide in-flight cap");
  assertContainsAll(docs.rootZh, [
    `| \`hyMaxConcurrency\` | \`${d}\` |`,
    `| \`HY_MAX_CONCURRENCY\` | 否 | \`${d}\`，Hy 单元并发，范围 1–${cap} |`,
  ], "README.md Hy concurrency");
  assertContainsAll(docs.rootEn, [
    `| \`hyMaxConcurrency\` | \`${d}\` |`,
    `| \`HY_MAX_CONCURRENCY\` | No | \`${d}\`, Hy unit concurrency, range 1–${cap} |`,
  ], "README.en.md Hy concurrency");
  assertContainsAll(docs.workerZh, [
    `| \`HY_MAX_CONCURRENCY\` | 否 | \`${d}\`，Hy 翻译单元并发，范围 1–${cap} |`,
  ], "worker/README.md Hy concurrency");
  assertContainsAll(docs.workerEn, [
    `| \`HY_MAX_CONCURRENCY\` | No | \`${d}\`, Hy unit concurrency, range 1–${cap} |`,
  ], "worker/README.en.md Hy concurrency");
  assert.ok(read("../worker/wrangler.jsonc").includes(`"HY_MAX_CONCURRENCY": "${d}"`), "wrangler.jsonc must declare HY_MAX_CONCURRENCY");
});
