// Unit tests for the batch pool shared by the plugin and the Worker (`src/batch-pool.mjs`).

import { test } from "node:test";
import assert from "node:assert/strict";

import { runBatches } from "../src/batch-pool.mjs";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test("batch pool: results keep batch order and concurrency is capped", async () => {
  let running = 0;
  let peak = 0;
  const results = await runBatches({
    batches: [0, 1, 2, 3, 4, 5],
    concurrency: 2,
    run: async (batch) => {
      running += 1;
      peak = Math.max(peak, running);
      await sleep(batch === 0 ? 20 : 2);
      running -= 1;
      return `r${batch}`;
    },
  });
  assert.deepEqual(results, ["r0", "r1", "r2", "r3", "r4", "r5"]);
  assert.equal(peak, 2);
});

test("batch pool: the first failure wins, siblings are cancelled and nothing more is dequeued", async () => {
  let started = 0;
  let cancelled = 0;
  const boom = new Error("first");
  await assert.rejects(
    runBatches({
      batches: [0, 1, 2, 3],
      concurrency: 2,
      run: (batch, _index, signal) => {
        started += 1;
        if (batch === 0) return Promise.reject(boom);
        return new Promise((_resolve, reject) =>
          signal.addEventListener("abort", () => { cancelled += 1; reject(signal.reason); }, { once: true }),
        );
      },
    }),
    (error) => error === boom,
  );
  assert.equal(started, 2);
  assert.equal(cancelled, 1);
});

test("batch pool: the caller's signal cancels the run and an empty list is fine", async () => {
  assert.deepEqual(await runBatches({ batches: [], concurrency: 4, run: async () => 1 }), []);
  const controller = new AbortController();
  controller.abort(new Error("stop"));
  let started = 0;
  await assert.rejects(
    runBatches({ batches: [0, 1], concurrency: 2, signal: controller.signal, run: async () => { started += 1; } }),
    /stop/,
  );
  assert.equal(started, 0);
});
