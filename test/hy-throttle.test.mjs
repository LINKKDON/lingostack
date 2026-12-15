// Unit tests for the process-wide Hy pacing (`src/hy/throttle.mjs`) and the
// short-text memo (`src/hy/memo.mjs`). No network, no host.

import { test } from "node:test";
import assert from "node:assert/strict";

import { createHyThrottle } from "../src/hy/throttle.mjs";
import { createHyMemo } from "../src/hy/memo.mjs";
import { parseRetryAfter } from "../src/hy/upstream.mjs";
import { ServiceError, upstreamError } from "../src/errors.mjs";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const limited = (retryAfterMs) => {
  const error = upstreamError("slow down", "upstream_rate_limited", 429);
  if (retryAfterMs !== undefined) error.retryAfterMs = retryAfterMs;
  return error;
};
const fast = (extra = {}) =>
  createHyThrottle({ inflight: 3, minIntervalMs: 0, retries: 3, backoffBaseMs: 1, backoffMaxMs: 5, recoverMs: 20, random: () => 0, ...extra });

test("throttle: never more than `inflight` tasks run at once", async () => {
  const throttle = fast({ inflight: 2 });
  let running = 0;
  let peak = 0;
  const task = async () => {
    running += 1;
    peak = Math.max(peak, running);
    await sleep(10);
    running -= 1;
    return "ok";
  };
  const results = await Promise.all(Array.from({ length: 6 }, () => throttle.run(task)));
  assert.deepEqual(results, Array(6).fill("ok"));
  assert.equal(peak, 2);
});

test("throttle: starts are spaced by `minIntervalMs`", async () => {
  const throttle = fast({ inflight: 5, minIntervalMs: 30 });
  const starts = [];
  await Promise.all(Array.from({ length: 3 }, () => throttle.run(async () => { starts.push(Date.now()); })));
  assert.equal(starts.length, 3);
  for (let i = 1; i < starts.length; i += 1) assert.ok(starts[i] - starts[i - 1] >= 15, `gap ${starts[i] - starts[i - 1]}ms`);
});

test("throttle: a 429 is retried and the unit then succeeds", async () => {
  const throttle = fast();
  let attempts = 0;
  const value = await throttle.run(async () => {
    attempts += 1;
    if (attempts <= 2) throw limited();
    return "译";
  });
  assert.equal(value, "译");
  assert.equal(attempts, 3);
});

test("throttle: gives up after `retries` and surfaces a 429 with Retry-After", async () => {
  const throttle = fast({ retries: 2 });
  let attempts = 0;
  await assert.rejects(
    throttle.run(async () => { attempts += 1; throw limited(); }),
    (error) =>
      error instanceof ServiceError &&
      error.status === 429 &&
      error.code === "upstream_rate_limited" &&
      Number(error.headers["retry-after"]) >= 1,
  );
  assert.equal(attempts, 3);
});

test("throttle: a Retry-After beyond the backoff ceiling is passed on, not waited out", async () => {
  const throttle = fast();
  let attempts = 0;
  await assert.rejects(
    throttle.run(async () => { attempts += 1; throw limited(30_000); }),
    (error) => error.status === 429 && Number(error.headers["retry-after"]) >= 30,
  );
  assert.equal(attempts, 1);
});

test("throttle: other errors are not retried", async () => {
  const throttle = fast();
  let attempts = 0;
  await assert.rejects(
    throttle.run(async () => { attempts += 1; throw upstreamError("boom", "upstream_http_error", 502); }),
    (error) => error.status === 502,
  );
  assert.equal(attempts, 1);
});

test("throttle: a 429 lowers the cap by one, and quiet time restores it", async () => {
  const throttle = fast({ inflight: 3, recoverMs: 25 });
  let attempts = 0;
  await throttle.run(async () => {
    attempts += 1;
    if (attempts === 1) throw limited();
    return "ok";
  });
  assert.equal(throttle.snapshot().limit, 2);
  await sleep(90);
  await throttle.run(async () => "ok"); // pumping applies the recovery
  assert.equal(throttle.snapshot().limit, 3);
});

test("throttle: a burst of 429s lowers the cap once per pause window, never below 1", async () => {
  const throttle = fast({ inflight: 4, backoffBaseMs: 40, backoffMaxMs: 40, recoverMs: 10_000 });
  const attemptsBy = [0, 0, 0];
  await Promise.all(
    attemptsBy.map((_, i) =>
      throttle.run(async () => {
        attemptsBy[i] += 1;
        if (attemptsBy[i] === 1) throw limited();
        return "ok";
      }),
    ),
  );
  assert.equal(throttle.snapshot().limit, 3); // three simultaneous 429s, one step
});

test("throttle: a waiting task leaves the queue when its signal aborts", async () => {
  const throttle = fast({ inflight: 1 });
  const hold = throttle.run(() => sleep(40));
  const controller = new AbortController();
  const waiting = throttle.run(async () => "never", controller.signal);
  controller.abort(new DOMException("stop", "AbortError"));
  await assert.rejects(waiting, (error) => error.name === "AbortError");
  await hold;
  assert.equal(throttle.snapshot().queued, 0);
  assert.equal(throttle.snapshot().active, 0);
});

test("throttle: an abort whose reason is a 429 is not counted as a new upstream 429", async () => {
  const throttle = fast({ inflight: 3, recoverMs: 10_000 });
  const stop = new AbortController();
  const reason = limited();
  let attempts = 0;
  const pending = throttle.run(
    () => {
      attempts += 1;
      return new Promise((_resolve, reject) =>
        stop.signal.addEventListener("abort", () => reject(stop.signal.reason), { once: true }),
      );
    },
    stop.signal,
  );
  await sleep(5);
  stop.abort(reason);
  await assert.rejects(pending, (error) => error === reason);
  assert.equal(attempts, 1);
  const snap = throttle.snapshot();
  assert.equal(snap.limit, 3);
  assert.equal(snap.pausedUntil, 0);
  assert.equal(snap.active, 0);
});

test("parseRetryAfter reads seconds and HTTP dates and ignores junk", () => {
  assert.equal(parseRetryAfter("3"), 3000);
  assert.equal(parseRetryAfter(" 0 "), 0);
  assert.equal(parseRetryAfter("Wed, 21 Oct 2026 07:28:05 GMT", Date.parse("Wed, 21 Oct 2026 07:28:00 GMT")), 5000);
  assert.equal(parseRetryAfter("Wed, 21 Oct 2026 07:27:00 GMT", Date.parse("Wed, 21 Oct 2026 07:28:00 GMT")), 0);
  assert.equal(parseRetryAfter("soon"), null);
  assert.equal(parseRetryAfter(""), null);
  assert.equal(parseRetryAfter(null), null);
});

test("memo: stores, expires after the TTL and evicts the least recently used", () => {
  let now = 0;
  const memo = createHyMemo({ maxEntries: 2, ttlMs: 100, now: () => now });
  memo.set("a", "1");
  memo.set("b", "2");
  assert.equal(memo.get("a"), "1"); // touch a: b is now the oldest
  memo.set("c", "3");
  assert.equal(memo.get("b"), undefined);
  assert.equal(memo.get("a"), "1");
  now = 101;
  assert.equal(memo.get("a"), undefined);
  assert.equal(memo.size(), 1); // only c is left, and it is expired lazily on read
});

test("memo: concurrent identical work starts once and all callers share the result", async () => {
  const memo = createHyMemo();
  let starts = 0;
  const start = async () => { starts += 1; await sleep(10); return { text: "确定" }; };
  const results = await Promise.all([memo.shared("k", start), memo.shared("k", start), memo.shared("k", start)]);
  assert.equal(starts, 1);
  assert.deepEqual(results, [{ text: "确定" }, { text: "确定" }, { text: "确定" }]);
});

test("memo: one caller leaving does not cancel the work for the others", async () => {
  const memo = createHyMemo();
  let workSignal;
  const start = (signal) => {
    workSignal = signal;
    return sleep(30).then(() => ({ text: "ok" }));
  };
  const first = new AbortController();
  const leaving = memo.shared("k", start, first.signal);
  const staying = memo.shared("k", start);
  first.abort(new DOMException("gone", "AbortError"));
  await assert.rejects(leaving, (error) => error.name === "AbortError");
  assert.deepEqual(await staying, { text: "ok" });
  assert.equal(workSignal.aborted, false);
});

test("memo: the work is cancelled once every caller has left, and a rejection is not cached", async () => {
  const memo = createHyMemo();
  let workSignal;
  const start = (signal) => {
    workSignal = signal;
    return new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
  };
  const only = new AbortController();
  const pending = memo.shared("k", start, only.signal);
  only.abort(new DOMException("gone", "AbortError"));
  await assert.rejects(pending, (error) => error.name === "AbortError");
  assert.equal(workSignal.aborted, true);

  // The key is free again: a new caller starts fresh work.
  let starts = 0;
  const value = await memo.shared("k", async () => { starts += 1; return { text: "fresh" }; });
  assert.deepEqual(value, { text: "fresh" });
  assert.equal(starts, 1);

  await assert.rejects(memo.shared("f", async () => { throw new Error("nope"); }), /nope/);
  assert.deepEqual(await memo.shared("f", async () => ({ text: "retry" })), { text: "retry" });
});
