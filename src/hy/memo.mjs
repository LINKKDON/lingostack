// Hy's memo: the generic one (`../memo.mjs`) with Hy's limits.

import { LIMITS } from "../limits.mjs";
import { createMemo } from "../memo.mjs";

export const createHyMemo = (initial = {}) =>
  createMemo({ maxEntries: LIMITS.hyCacheEntries, ttlMs: LIMITS.hyCacheTtlMs, ...initial });

/** The one memo every Hy request in this process shares. */
export const sharedMemo = createHyMemo();
