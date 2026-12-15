// The one way every host (magpie plugin and Cloudflare Worker) translates a list of
// Doubao units: answer repeats and recent texts from the memo, send only the rest in
// batches through the shared pool and the process-wide pacing, and put each batch's
// result into the memo as soon as it arrives.
//
// - Repeats inside one request are sent once and fanned back out to every position.
// - Short units (<= LIMITS.doubaoCacheUnitChars) are remembered across requests, so a
//   host that re-sends a request after a failure only pays for the batches that did
//   not finish; the ones that did are already in the memo.
// - Long units are never cached or merged: they are sent as they are.
//
// `send(batch, signal)` is the host's own upstream call (it owns the per-attempt
// timeout and the credentials); it must resolve to one string per unit of `batch`.

import { runBatches } from "./batch-pool.mjs";
import { sharedDoubaoMemo } from "./doubao-memo.mjs";
import { sharedDoubaoThrottle } from "./doubao-throttle.mjs";
import { upstreamError } from "./errors.mjs";
import { LIMITS } from "./limits.mjs";
import { planBatches } from "./units.mjs";

/**
 * @param {object} args
 * @param {string[]} args.texts       units, in order
 * @param {string} args.engine
 * @param {string} args.target
 * @param {number|string} args.scene
 * @param {number} args.concurrency   batches in flight for this request
 * @param {AbortSignal} [args.signal]
 * @param {(batch: string[], signal: AbortSignal) => Promise<string[]>} args.send
 * @returns {Promise<string[]>} one translation per input unit, in order
 */
export async function translateTexts({
  texts,
  engine,
  target,
  scene,
  concurrency,
  signal,
  send,
  memo = sharedDoubaoMemo,
  throttle = sharedDoubaoThrottle,
}) {
  const scope = `${engine}\u0000${target}\u0000${scene}\u0000`;
  const out = new Array(texts.length);
  const pending = []; // { text, indices, cacheable }: what still has to be sent
  const byText = new Map();

  texts.forEach((text, index) => {
    const cacheable = text.length <= LIMITS.doubaoCacheUnitChars;
    if (cacheable) {
      const hit = memo.get(scope + text);
      if (hit !== undefined) {
        out[index] = hit;
        return;
      }
      const queued = byText.get(text);
      if (queued) {
        queued.indices.push(index);
        return;
      }
    }
    const entry = { text, indices: [index], cacheable };
    if (cacheable) byText.set(text, entry);
    pending.push(entry);
  });
  if (pending.length === 0) return out;

  // The request was already checked against the four-batch ceiling on its full list;
  // what is left can only be smaller, so it is planned without that ceiling.
  const batches = planBatches(
    pending.map((entry) => entry.text),
    { maxBatches: Infinity },
  );
  const starts = [];
  let offset = 0;
  for (const batch of batches) {
    starts.push(offset);
    offset += batch.length;
  }

  await runBatches({
    batches,
    concurrency,
    signal,
    run: async (batch, index, batchSignal) => {
      const translated = await throttle.run(() => send(batch, batchSignal), batchSignal);
      if (!Array.isArray(translated) || translated.length !== batch.length) {
        throw upstreamError("Doubao returned an incomplete translation.", "upstream_incomplete_result");
      }
      translated.forEach((text, i) => {
        const entry = pending[starts[index] + i];
        for (const position of entry.indices) out[position] = text;
        if (entry.cacheable) memo.set(scope + entry.text, text);
      });
      return translated;
    },
  });
  return out;
}
