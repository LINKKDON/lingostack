// Single source of truth for every numeric limit and the model catalogue.
//
// These numbers used to be copied into each shape (plugin, Worker, README,
// CONTRACT.md) and had already drifted three times: the language count, the
// request-body ceiling, and the Worker version string. Everything that can be
// compared against documentation lives here; `test/docs.test.mjs` reads the
// tables in README.md / worker/README.md and fails when they disagree.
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
  hyMaxConcurrency: 16,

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
  { id: "doubao-ai-translation", name: "Doubao AI Translation", engine: "1" },
  { id: "volcengine-translate", name: "Volcengine Translate", engine: "0" },
  { id: "microsoft-translator", name: "Microsoft Translator", engine: "3" },
]);
