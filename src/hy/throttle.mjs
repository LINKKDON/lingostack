// Hy's share of the process-wide pacing: the generic throttle (`../throttle.mjs`)
// with Hy's limits and Hy's notion of a retryable 429.

import { ServiceError } from "../errors.mjs";
import { LIMITS } from "../limits.mjs";
import { createThrottle } from "../throttle.mjs";

export const isHyRateLimited = (error) =>
  error instanceof ServiceError && error.status === 429 && error.code === "upstream_rate_limited";

export const createHyThrottle = (initial = {}) =>
  createThrottle({
    inflight: LIMITS.hyInflight,
    minIntervalMs: LIMITS.hyMinIntervalMs,
    retries: LIMITS.hyRateLimitRetries,
    backoffBaseMs: LIMITS.hyBackoffBaseMs,
    backoffMaxMs: LIMITS.hyBackoffMaxMs,
    recoverMs: LIMITS.hyRecoverMs,
    retryable: isHyRateLimited,
    ...initial,
  });

/** The one throttle every Hy request in this process shares. */
export const sharedThrottle = createHyThrottle();
