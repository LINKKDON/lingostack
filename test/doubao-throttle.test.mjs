// Unit tests for Doubao's share of the process-wide pacing (`src/doubao-throttle.mjs`).
// No network, no host.

import { test } from "node:test";
import assert from "node:assert/strict";

import { createDoubaoThrottle, isDoubaoRateLimited, sharedDoubaoThrottle } from "../src/doubao-throttle.mjs";
import { ServiceError, upstreamError } from "../src/errors.mjs";
import { LIMITS } from "../src/limits.mjs";

const fast = (extra = {}) =>
  createDoubaoThrottle({ minIntervalMs: 0, backoffBaseMs: 1, backoffMaxMs: 5, recoverMs: 20, random: () => 0, ...extra });
const plain429 = (headers) => upstreamError("Doubao rate limit reached.", "upstream_rate_limit", 429, headers);
const quota429 = () => upstreamError("Doubao rate-limited this session.", "upstream_quota_exceeded", 429);

test("doubao throttle: only a plain HTTP 429 is retryable", () => {
  assert.equal(isDoubaoRateLimited(plain429()), true);
  assert.equal(isDoubaoRateLimited(quota429()), false);
  assert.equal(isDoubaoRateLimited(upstreamError("x", "upstream_http_error", 502)), false);
  assert.equal(isDoubaoRateLimited(new Error("boom")), false);
});

test("doubao throttle: a plain 429 is retried and the batch then succeeds", async () => {
  const throttle = fast();
  let attempts = 0;
  const value = await throttle.run(async () => {
    attempts += 1;
    if (attempts === 1) throw plain429();
    return "ok";
  });
  assert.equal(value, "ok");
  assert.equal(attempts, 2);
});

test("doubao throttle: the risk-control quota 429 is never retried", async () => {
  const throttle = fast();
  let attempts = 0;
  await assert.rejects(
    throttle.run(async () => { attempts += 1; throw quota429(); }),
    (error) => error instanceof ServiceError && error.status === 429 && error.code === "upstream_quota_exceeded",
  );
  assert.equal(attempts, 1);
});

test("doubao throttle: gives up after the retries and keeps the Doubao error code", async () => {
  const throttle = fast({ retries: 2 });
  let attempts = 0;
  await assert.rejects(
    throttle.run(async () => { attempts += 1; throw plain429(); }),
    (error) =>
      error instanceof ServiceError &&
      error.status === 429 &&
      error.code === "upstream_rate_limit" &&
      Number(error.headers["retry-after"]) >= 1,
  );
  assert.equal(attempts, 3);
});

test("doubao throttle: an upstream Retry-After beyond the backoff ceiling is passed on, not waited out", async () => {
  const throttle = fast();
  let attempts = 0;
  await assert.rejects(
    throttle.run(async () => { attempts += 1; throw plain429({ "retry-after": "120" }); }),
    (error) => error.code === "upstream_rate_limit" && Number(error.headers["retry-after"]) >= 120,
  );
  assert.equal(attempts, 1);
});

test("doubao throttle: shipped profile is more careful than Hy's", () => {
  assert.equal(LIMITS.doubaoRateLimitRetries <= LIMITS.hyRateLimitRetries, true);
  assert.equal(LIMITS.doubaoBackoffBaseMs >= LIMITS.hyBackoffBaseMs, true);
  sharedDoubaoThrottle.reset();
  assert.equal(sharedDoubaoThrottle.snapshot().limit, LIMITS.doubaoInflight);
});
