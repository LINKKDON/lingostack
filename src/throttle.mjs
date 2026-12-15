// Process-wide pacing for one upstream, shared by every engine.
//
// An upstream answers 429 when a burst is too large, and a host that re-sends a
// failed request at once turns one 429 into several. Every request to an
// upstream therefore passes through one shared throttle per process (or Worker
// isolate): a cap on requests in flight, a minimum spacing between request
// starts, and a pause after any 429. A rate-limited unit is retried here with
// jittered exponential backoff, so one 429 no longer fails the whole request.
//
// The throttle knows nothing about a specific engine: what counts as a
// retryable rate limit is the `retryable(error)` predicate each engine passes
// in. Anything else (for example an account-level quota) is rethrown untouched.
//
// No side effects at import time; `errors` is the only import, so the module is
// safe for the Worker bundle.

import { upstreamError } from "./errors.mjs";

const DEFAULTS = Object.freeze({
  inflight: 4,
  minIntervalMs: 0,
  retries: 3,
  backoffBaseMs: 1_000,
  backoffMaxMs: 10_000,
  recoverMs: 15_000,
  retryable: () => false,
});

/** Longest pause a single rate-limit answer may impose on the whole process. */
const MAX_PAUSE_MS = 60_000;

const abortReason = (signal) => signal.reason ?? new DOMException("Aborted", "AbortError");

/** `Retry-After` as milliseconds: delta-seconds or an HTTP date; otherwise null. */
export function parseRetryAfter(value, now = Date.now()) {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text) return null;
  let ms;
  if (/^\d+$/.test(text)) ms = Number(text) * 1000;
  else {
    const at = Date.parse(text);
    if (!Number.isFinite(at)) return null;
    ms = at - now;
  }
  return Number.isFinite(ms) ? Math.min(3_600_000, Math.max(0, ms)) : null;
}

// The upstream's own pacing hint: an explicit `retryAfterMs`, else the
// `retry-after` header the error already carries.
function hintOf(error) {
  if (Number.isFinite(error.retryAfterMs)) return error.retryAfterMs;
  return parseRetryAfter(error.headers?.["retry-after"]);
}

/**
 * `run(task, signal)` waits for a slot, runs `task`, and retries it on a
 * retryable 429. The slot is released while a retry waits, so a paused unit
 * never blocks others.
 */
export function createThrottle(initial = {}) {
  const base = { ...DEFAULTS, now: () => Date.now(), random: Math.random, ...initial };
  let cfg = base;
  let limit = cfg.inflight; // current in-flight cap: drops on 429, recovers with time
  let active = 0;
  let nextStartAt = 0;
  let pausedUntil = 0;
  let lastPenaltyAt = 0;
  let timer = null;
  const waiters = [];

  // One step back toward the configured cap for every quiet `recoverMs`.
  const recover = (t) => {
    if (limit >= cfg.inflight || t < pausedUntil) return;
    const steps = Math.floor((t - lastPenaltyAt) / cfg.recoverMs);
    if (steps > 0) {
      limit = Math.min(cfg.inflight, limit + steps);
      lastPenaltyAt += steps * cfg.recoverMs;
    }
  };

  const pump = () => {
    clearTimeout(timer);
    timer = null;
    recover(cfg.now());
    while (waiters.length > 0 && active < limit) {
      const t = cfg.now();
      const wait = Math.max(nextStartAt, pausedUntil) - t;
      if (wait > 0) {
        timer = setTimeout(pump, wait);
        return;
      }
      const waiter = waiters.shift();
      waiter.signal?.removeEventListener("abort", waiter.onAbort);
      active += 1;
      nextStartAt = t + cfg.minIntervalMs;
      let released = false;
      waiter.resolve(() => {
        if (released) return;
        released = true;
        active -= 1;
        pump();
      });
    }
  };

  const acquire = (signal) =>
    new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(abortReason(signal));
        return;
      }
      const waiter = { resolve, signal, onAbort: null };
      waiter.onAbort = () => {
        const index = waiters.indexOf(waiter);
        if (index >= 0) waiters.splice(index, 1);
        reject(abortReason(signal));
      };
      signal?.addEventListener("abort", waiter.onAbort, { once: true });
      waiters.push(waiter);
      pump();
    });

  // Several units usually hit the same 429 burst: lower the cap once per pause
  // window, but extend the pause every time.
  const penalize = (waitMs) => {
    const t = cfg.now();
    if (t >= pausedUntil) limit = Math.max(1, limit - 1);
    lastPenaltyAt = t;
    pausedUntil = Math.max(pausedUntil, t + waitMs);
  };

  // Exponential backoff with up to 25% jitter; a larger Retry-After wins.
  const backoffMs = (attempt, retryAfterMs) => {
    const exp = Math.min(cfg.backoffMaxMs, cfg.backoffBaseMs * 2 ** attempt);
    const wait = Math.max(exp, retryAfterMs ?? 0);
    return Math.round(wait + cfg.random() * wait * 0.25);
  };

  async function run(task, signal) {
    for (let attempt = 0; ; attempt += 1) {
      const release = await acquire(signal);
      try {
        return await task();
      } catch (error) {
        // A cancelled unit rethrows the abort reason, which may be the very 429
        // that cancelled it (a sibling failed first). That is not a new upstream
        // answer: don't penalize or retry again.
        if (signal?.aborted || !cfg.retryable(error)) throw error;
        const hint = hintOf(error);
        const wait = Math.min(backoffMs(attempt, hint), MAX_PAUSE_MS);
        penalize(wait);
        // A Retry-After beyond the backoff ceiling is the upstream asking the
        // caller to come back later: stop retrying and pass the wish on.
        const giveUp = attempt >= cfg.retries || (hint !== null && hint > cfg.backoffMaxMs);
        if (!giveUp) continue;
        // Pass the upstream's own wish on untruncated; the process-wide pause is
        // capped at MAX_PAUSE_MS, but the caller should hear the real number.
        const advertisedMs = hint !== null && hint > cfg.backoffMaxMs ? hint : wait;
        throw upstreamError(error.message, error.code, 429, {
          "retry-after": String(Math.max(1, Math.ceil(advertisedMs / 1000))),
        });
      } finally {
        release();
      }
    }
  }

  return {
    run,
    /** Test hook: override any setting (`inflight`, `minIntervalMs`, `now`, ...). */
    configure(patch = {}) {
      cfg = { ...cfg, ...patch };
      limit = cfg.inflight;
      pump();
    },
    /** Test hook: drop all state and return to the settings it was created with. */
    reset() {
      clearTimeout(timer);
      timer = null;
      for (const waiter of waiters.splice(0)) waiter.signal?.removeEventListener("abort", waiter.onAbort);
      cfg = base;
      limit = cfg.inflight;
      active = 0;
      nextStartAt = 0;
      pausedUntil = 0;
      lastPenaltyAt = 0;
    },
    snapshot: () => ({ limit, active, queued: waiters.length, pausedUntil }),
  };
}
