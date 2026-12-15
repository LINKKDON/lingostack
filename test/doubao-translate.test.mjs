// Unit tests for the shared Doubao list translation (`src/doubao-translate.mjs`):
// repeats, the memo, and what survives a failed request. No network, no host.

import { test } from "node:test";
import assert from "node:assert/strict";

import { createDoubaoMemo } from "../src/doubao-memo.mjs";
import { createDoubaoThrottle } from "../src/doubao-throttle.mjs";
import { translateTexts } from "../src/doubao-translate.mjs";
import { LIMITS } from "../src/limits.mjs";

const fresh = () => ({
  memo: createDoubaoMemo(),
  throttle: createDoubaoThrottle({ minIntervalMs: 0, backoffBaseMs: 1, backoffMaxMs: 5, recoverMs: 20 }),
});
const echo = (calls) => async (batch) => {
  calls.push(batch);
  return batch.map((text) => `译${text}`);
};
const base = { engine: "1", target: "zh", scene: 2, concurrency: 2 };

test("translateTexts: repeats in one request are sent once and fanned out", async () => {
  const calls = [];
  const out = await translateTexts({ ...base, ...fresh(), texts: ["a", "b", "a", "c", "b"], send: echo(calls) });
  assert.deepEqual(out, ["译a", "译b", "译a", "译c", "译b"]);
  assert.deepEqual(calls.flat(), ["a", "b", "c"]);
});

test("translateTexts: a second request is answered from the memo", async () => {
  const calls = [];
  const deps = fresh();
  await translateTexts({ ...base, ...deps, texts: ["a", "b"], send: echo(calls) });
  const out = await translateTexts({ ...base, ...deps, texts: ["b", "a", "new"], send: echo(calls) });
  assert.deepEqual(out, ["译b", "译a", "译new"]);
  assert.deepEqual(calls.flat(), ["a", "b", "new"]);
});

test("translateTexts: a fully remembered request makes no upstream call", async () => {
  const calls = [];
  const deps = fresh();
  await translateTexts({ ...base, ...deps, texts: ["a"], send: echo(calls) });
  await translateTexts({ ...base, ...deps, texts: ["a", "a"], send: echo(calls) });
  assert.equal(calls.length, 1);
});

test("translateTexts: another engine, target or scene is not a hit", async () => {
  const calls = [];
  const deps = fresh();
  await translateTexts({ ...base, ...deps, texts: ["a"], send: echo(calls) });
  await translateTexts({ ...base, ...deps, engine: "0", texts: ["a"], send: echo(calls) });
  await translateTexts({ ...base, ...deps, target: "ja", texts: ["a"], send: echo(calls) });
  await translateTexts({ ...base, ...deps, scene: 3, texts: ["a"], send: echo(calls) });
  assert.equal(calls.length, 4);
});

test("translateTexts: units over the cache limit are neither cached nor merged", async () => {
  const calls = [];
  const long = "x".repeat(LIMITS.doubaoCacheUnitChars + 1);
  const deps = fresh();
  await translateTexts({ ...base, ...deps, texts: [long, long], send: echo(calls) });
  await translateTexts({ ...base, ...deps, texts: [long], send: echo(calls) });
  assert.equal(calls.flat().length, 3);
});

test("translateTexts: batches that finished before a failure stay in the memo", async () => {
  const texts = Array.from({ length: LIMITS.batchSize + 1 }, (_, i) => `t${i}`);
  const deps = fresh();
  let calls = 0;
  await assert.rejects(
    translateTexts({
      ...base,
      ...deps,
      concurrency: 1,
      texts,
      send: async (batch) => {
        calls += 1;
        if (calls === 2) throw new Error("boom");
        return batch.map((text) => `译${text}`);
      },
    }),
    /boom/,
  );
  const resent = [];
  const out = await translateTexts({ ...base, ...deps, texts, send: echo(resent) });
  assert.deepEqual(resent.flat(), [`t${LIMITS.batchSize}`], "only the unfinished batch is sent again");
  assert.equal(out.length, texts.length);
  assert.equal(out[0], "译t0");
});

test("translateTexts: a batch with the wrong number of results is an incomplete translation", async () => {
  await assert.rejects(
    translateTexts({ ...base, ...fresh(), texts: ["a", "b"], send: async () => ["only one"] }),
    (error) => error.code === "upstream_incomplete_result",
  );
});
