// Shared resource limits and the advertised Doubao model catalogue.
//
// The plugin, Worker and documentation reuse these common values; provider-
// specific defaults and upstream engine aliases also live in their own modules.
// `test/docs.test.mjs` checks the documented tables against the shared limits.
//
// Zero imports, zero side effects: safe to pull into the Worker bundle.

export const LIMITS = Object.freeze({
  // HTTP request body a client may send, per shape.
  pluginBodyBytes: 2 * 1024 * 1024,
  // 20,000 UTF-16 units are at most ~120,000 bytes once JSON-escaped; 256 KiB
  // clears that with room for the envelope, so the *character* rule is the one
  // that refuses over-long input, not an accident of byte counting.
  workerBodyBytes: 256 * 1024,

  // One request.
  totalChars: 20_000,
  units: 200,
  // One translation unit.
  unitChars: 10_000,
  // Longest sentence the `subtitle-context` stitcher builds before breaking.
  mergedChars: 800,

  // Batching.
  batchSize: 50,
  batchChars: 10_000,
  batches: 4,

  // Hy: the endpoint takes one segment per call.
  hyUnitChars: 10_000,
  hyTotalChars: 40_000,
  // Keep anonymous login and each upstream response bounded even when the
  // caller leaves a stream open or the upstream sends an unexpectedly large body.
  hyLoginTimeoutMs: 10_000,
  upstreamResponseBytes: 512 * 1024,
  hyResponseBytes: 256 * 1024,
  hyMaxConcurrency: 16,
  // Hy pacing shared by every request in one process / Worker isolate: requests
  // in flight, spacing between starts, 429 retries and backoff, and the
  // in-memory memo of short repeated units.
  // Default 6 workers per request; 8 in flight for the whole process. One live run
  // (one 322-segment page, 256 upstream calls) took about 42 s at 4, 30 s at 6 and
  // 27 s at 8 with 100 ms spacing and no 429; 8 with no spacing drew 429s. Spacing of
  // 100 ms (10 starts/s) sets a floor near 26 s, so past 6 a single request gains
  // little; the cap of 8 leaves room for several requests or keys at once. The
  // adaptive cap steps down on a 429 and recovers on its own.
  // `hyInflight` caps every Hy request in the process together. One request runs
  // min(hyMaxConcurrency, its unit count) workers, and workers past the cap wait in
  // the throttle. The Worker sets that count with HY_MAX_CONCURRENCY (1 to hyInflight).
  hyInflight: 8,
  hyDefaultConcurrency: 6,
  hyMinIntervalMs: 100,
  hyRateLimitRetries: 3,
  hyBackoffBaseMs: 1_000,
  hyBackoffMaxMs: 10_000,
  hyRecoverMs: 15_000,
  hyCacheEntries: 1_000,
  hyCacheTtlMs: 1_800_000,
  hyCacheUnitChars: 1_000,
  // Doubao pacing, same mechanism (`src/throttle.mjs`) with a more careful profile:
  // one Cookie is one account, so spacing and backoff are longer and there are
  // fewer retries. Only a plain HTTP 429 is retried; the risk-control quota codes
  // are never retried (see `src/doubao-throttle.mjs`).
  doubaoInflight: 4,
  // No start spacing: a request has at most four batches, each takes seconds, and
  // serialising their starts would only cost throughput.
  doubaoMinIntervalMs: 0,
  doubaoRateLimitRetries: 2,
  doubaoBackoffBaseMs: 2_000,
  doubaoBackoffMaxMs: 15_000,
  doubaoRecoverMs: 30_000,
  // Doubao memo: short units are remembered across requests (see `src/doubao-translate.mjs`).
  doubaoCacheEntries: 1_000,
  doubaoCacheTtlMs: 1_800_000,
  doubaoCacheUnitChars: 1_000,

  // Concurrency.
  defaultConcurrency: 4,
  maxConcurrency: 4,

  // Worker shell.
  workerResponseBytes: 256 * 1024,
  workerOverallTimeoutMs: 90_000,
  workerRequestTimeoutMs: 45_000,
});

/** The three Doubao engines, in the order they are advertised. */
export const DOUBAO_MODELS = Object.freeze([
  { id: "doubao-translation", name: "Doubao Translation", engine: "1" },
  { id: "volcengine-translate", name: "Volcengine Translate", engine: "0" },
  { id: "microsoft-translator", name: "Microsoft Translator", engine: "3" },
]);
