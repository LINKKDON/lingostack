// Doubao's memo: the generic one (`./memo.mjs`) with Doubao's limits.
//
// Keys carry engine, target language and scene (see `./doubao-translate.mjs`), so a
// translation is only reused for the same engine, language and scene. The Cookie is
// deliberately not part of the key: the same text translates the same for any account.

import { LIMITS } from "./limits.mjs";
import { createMemo } from "./memo.mjs";

export const createDoubaoMemo = (initial = {}) =>
  createMemo({ maxEntries: LIMITS.doubaoCacheEntries, ttlMs: LIMITS.doubaoCacheTtlMs, ...initial });

/** The one memo every Doubao request in this process shares. */
export const sharedDoubaoMemo = createDoubaoMemo();
