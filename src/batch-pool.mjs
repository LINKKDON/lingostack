// One batch pool for every host (magpie plugin and Cloudflare Worker).
//
// Batches run concurrently up to `concurrency`; results keep the batch order so
// `rebuild` still aligns one result per unit. After the first failure nothing is
// dequeued any more and in-flight siblings are cancelled; the first failure is
// the one reported (sibling cancellation is only cleanup).
//
// `run(batch, index, signal)` receives a signal that already includes the
// caller's `signal` and the pool's own cancellation.

import { combineSignals } from "./plugin-kit.mjs";

export async function runBatches({ batches, concurrency, signal, run }) {
  const task = new AbortController();
  const pooled = combineSignals(signal, task.signal);
  const results = new Array(batches.length);
  let next = 0;
  let failed = false;
  let firstError;
  const workers = Math.max(1, Math.min(concurrency, batches.length));
  await Promise.all(
    Array.from({ length: workers }, async () => {
      try {
        while (!failed && next < batches.length) {
          pooled.throwIfAborted();
          const index = next++;
          results[index] = await run(batches[index], index, pooled);
        }
      } catch (error) {
        if (!failed) {
          failed = true;
          firstError = error;
          task.abort(error);
        }
      }
    }),
  );
  if (failed) throw firstError;
  return results;
}
