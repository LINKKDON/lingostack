// Doubao's share of the process-wide pacing: the generic throttle (`./throttle.mjs`)
// with Doubao-specific rules.
//
// - Only a plain HTTP 429 (`upstream_rate_limit`) is retried. The SSE quota codes
//   710022002 / 710022013 (`upstream_quota_exceeded`) are Doubao's account or
//   session risk control: waiting does not lift them and re-sending only makes
//   the session look more automated, so they pass through unretried.
// - One Cookie is one account, so the cap, the start spacing and the backoff are
//   more conservative than Hy's, and fewer retries are made.

import { ServiceError } from "./errors.mjs";
import { LIMITS } from "./limits.mjs";
import { createThrottle } from "./throttle.mjs";

export const isDoubaoRateLimited = (error) =>
  error instanceof ServiceError && error.status === 429 && error.code === "upstream_rate_limit";

export const createDoubaoThrottle = (initial = {}) =>
  createThrottle({
    inflight: LIMITS.doubaoInflight,
    minIntervalMs: LIMITS.doubaoMinIntervalMs,
    retries: LIMITS.doubaoRateLimitRetries,
    backoffBaseMs: LIMITS.doubaoBackoffBaseMs,
    backoffMaxMs: LIMITS.doubaoBackoffMaxMs,
    recoverMs: LIMITS.doubaoRecoverMs,
    retryable: isDoubaoRateLimited,
    ...initial,
  });

/** The one throttle every Doubao batch in this process shares. */
export const sharedDoubaoThrottle = createDoubaoThrottle();
