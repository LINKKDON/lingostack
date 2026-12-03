// Documentation consistency: the numbers in README.md / worker/README.md must
// come from src/limits.mjs. Every drift this project has shipped — the language
// count, the request-body ceiling, the Worker version — was a copy that nobody
// compared. This test is that comparison.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { LIMITS, DOUBAO_MODELS } from "../src/limits.mjs";

const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
const workerReadme = readFileSync(new URL("../worker/README.md", import.meta.url), "utf8");

const num = (value) => value.toLocaleString("en-US");

test("README 限制表与 limits.mjs 一致", () => {
  const rows = [
    `| HTTP 请求体 | ${LIMITS.pluginBodyBytes / 1024 / 1024} MiB |`,
    `| 一次请求正文总量 | ${num(LIMITS.totalChars)} 字符 |`,
    `| 单个翻译单元 | ${num(LIMITS.unitChars)} 字符 |`,
    `| 一次请求翻译单元数 | ${num(LIMITS.units)} |`,
    `| 每批 | ${LIMITS.batchSize} 条且 ≤ ${num(LIMITS.batchChars)} 字符 |`,
  ];
  for (const row of rows) assert.ok(readme.includes(row), `README 缺少或数值漂移：${row}`);
});

test("worker/README 限制表与 limits.mjs 一致", () => {
  const rows = [
    `| 请求体上限 | ${LIMITS.workerBodyBytes / 1024} KiB（见下） |`,
    `| 翻译正文总长 | ${num(LIMITS.totalChars)} 字符 |`,
    `| 单行 / 单条字幕 / 上下文组 | ${num(LIMITS.unitChars)} 字符 |`,
    `| 非空翻译单元 | ${num(LIMITS.units)} 个 |`,
    `| 上游批次 | ≤ ${LIMITS.batches} 批（每批 ≤ ${LIMITS.batchSize} 单元且 ≤ ${num(LIMITS.batchChars)} 字符）`,
    `| 译文总量 | ${LIMITS.workerResponseBytes / 1024} KiB |`,
  ];
  for (const row of rows) assert.ok(workerReadme.includes(row), `worker/README 缺少或数值漂移：${row}`);
});

test("模型数量与 limits.mjs 一致", () => {
  assert.equal(DOUBAO_MODELS.length, 3);
  assert.ok(readme.includes("等三个"), "README 应写「等三个」豆包模型");
  assert.ok(workerReadme.includes("3 个豆包模型 + `hy-translation`"));
});

test("文档不再提已经不存在的 Responses / Anthropic 协议", () => {
  for (const doc of [readme, workerReadme]) {
    assert.ok(!doc.includes("/v1/responses"), "文档仍提到 /v1/responses");
    assert.ok(!doc.includes("/v1/messages"), "文档仍提到 /v1/messages");
    assert.ok(!/Anthropic Messages/.test(doc), "文档仍提到 Anthropic Messages");
  }
});
