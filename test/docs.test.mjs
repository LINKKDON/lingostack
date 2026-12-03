// Documentation consistency: the numbers in the READMEs must come from
// src/limits.mjs. Every drift this project has shipped — the language count,
// the request-body ceiling, the Worker version — was a copy that nobody
// compared. This test is that comparison.
//
// Each README ships in two languages: README.md is Simplified Chinese (the
// default) and README.en.md is English, for both the repo root and worker/.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { LIMITS, DOUBAO_MODELS } from "../src/limits.mjs";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

const rootZh = read("../README.md");
const rootEn = read("../README.en.md");
const workerZh = read("../worker/README.md");
const workerEn = read("../worker/README.en.md");

const num = (value) => value.toLocaleString("en-US");

const ROOT_ZH_ROWS = (L) => [
  `| HTTP 请求体 | ${L.pluginBodyBytes / 1024 / 1024} MiB |`,
  `| 一次请求正文总量 | ${num(L.totalChars)} 字符 |`,
  `| 单个翻译单元 | ${num(L.unitChars)} 字符 |`,
  `| 一次请求翻译单元数 | ${num(L.units)} |`,
  `| 每批 | ${L.batchSize} 条且 ≤ ${num(L.batchChars)} 字符 |`,
];

const ROOT_EN_ROWS = (L) => [
  `| HTTP request body | ${L.pluginBodyBytes / 1024 / 1024} MiB |`,
  `| Total text per request | ${num(L.totalChars)} chars |`,
  `| Single translation unit | ${num(L.unitChars)} chars |`,
  `| Translation units per request | ${num(L.units)} |`,
  `| Per batch | ${L.batchSize} units and ≤ ${num(L.batchChars)} chars |`,
];

const WORKER_ZH_ROWS = (L) => [
  `| HTTP 请求体 | ${L.workerBodyBytes / 1024} KiB（\`\\uXXXX\` 转义下仍容纳 ${num(L.totalChars)} 字符） |`,
  `| 翻译正文总长 | ${num(L.totalChars)} 字符 |`,
  `| 单行 / 单条字幕 / 上下文组 | ${num(L.unitChars)} 字符 |`,
  `| 非空翻译单元 | ${num(L.units)} 个 |`,
  `| 上游批次 | ≤ ${L.batches} 批（每批 ≤ ${L.batchSize} 单元且 ≤ ${num(L.batchChars)} 字符）`,
  `| 译文总量 | ${L.workerResponseBytes / 1024} KiB |`,
];

const WORKER_EN_ROWS = (L) => [
  `| HTTP request body | ${L.workerBodyBytes / 1024} KiB (still holds ${num(L.totalChars)} chars under \`\\uXXXX\` escaping) |`,
  `| Total text | ${num(L.totalChars)} chars |`,
  `| Single line / cue / context group | ${num(L.unitChars)} chars |`,
  `| Non-empty translation units | ${num(L.units)} |`,
  `| Upstream batches | ≤ ${L.batches} batches (≤ ${L.batchSize} units and ≤ ${num(L.batchChars)} chars each) |`,
  `| Total output | ${L.workerResponseBytes / 1024} KiB |`,
];

test("README (zh) 限制表与 limits.mjs 一致", () => {
  for (const row of ROOT_ZH_ROWS(LIMITS)) assert.ok(rootZh.includes(row), `README.md 缺少或数值漂移：${row}`);
});

test("README.en 限制表与 limits.mjs 一致", () => {
  for (const row of ROOT_EN_ROWS(LIMITS)) assert.ok(rootEn.includes(row), `README.en.md 缺少或数值漂移：${row}`);
});

test("worker/README (zh) 限制表与 limits.mjs 一致", () => {
  for (const row of WORKER_ZH_ROWS(LIMITS)) assert.ok(workerZh.includes(row), `worker/README.md 缺少或数值漂移：${row}`);
});

test("worker/README.en 限制表与 limits.mjs 一致", () => {
  for (const row of WORKER_EN_ROWS(LIMITS)) assert.ok(workerEn.includes(row), `worker/README.en.md 缺少或数值漂移：${row}`);
});

test("模型数量与 limits.mjs 一致", () => {
  assert.equal(DOUBAO_MODELS.length, 3);
  assert.ok(rootZh.includes("等三个"), "README.md 应写「等三个」豆包模型");
  assert.ok(rootEn.includes("and two siblings"), "README.en.md 应写「and two siblings」");
  assert.ok(workerZh.includes("3 个豆包模型 + `hy-translation`"), "worker/README.md 模型数量文案漂移");
  assert.ok(workerEn.includes("3 Doubao models + `hy-translation`"), "worker/README.en.md 模型数量文案漂移");
});

test("两种语言版本互相链接", () => {
  assert.ok(rootZh.includes("[English](README.en.md)"), "README.md 缺英文链接");
  assert.ok(rootEn.includes("[简体中文](README.md)"), "README.en.md 缺中文链接");
  assert.ok(workerZh.includes("[English](README.en.md)"), "worker/README.md 缺英文链接");
  assert.ok(workerEn.includes("[简体中文](README.md)"), "worker/README.en.md 缺中文链接");
});

test("文档不再提已经不存在的 Responses / Anthropic 协议", () => {
  for (const doc of [rootZh, rootEn, workerZh, workerEn]) {
    assert.ok(!doc.includes("/v1/responses"), "文档仍提到 /v1/responses");
    assert.ok(!doc.includes("/v1/messages"), "文档仍提到 /v1/messages");
    assert.ok(!/Anthropic Messages/.test(doc), "文档仍提到 Anthropic Messages");
  }
});
