import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readAdaptedRequest, waitWithSignal } from "../src/plugin-kit.mjs";
import { fetchAccountInfo } from "../src/doubao.mjs";
import { createHyAuth, translateSegment } from "../src/hy/upstream.mjs";
import { translateHyText } from "../src/hy/plugin.mjs";
import { LIMITS } from "../src/limits.mjs";
import { sharedMemo } from "../src/hy/memo.mjs";
import { sharedThrottle } from "../src/hy/throttle.mjs";
import { sharedDoubaoThrottle } from "../src/doubao-throttle.mjs";

// The Hy memo and throttle are process-wide: a 429 in one test must not pause
// or pre-fill the next, and retries must take milliseconds, not seconds.
beforeEach(() => {
  sharedDoubaoMemo.reset();
  sharedMemo.reset();
  sharedThrottle.reset();
  sharedThrottle.configure({ minIntervalMs: 0, backoffBaseMs: 1, backoffMaxMs: 5, recoverMs: 20 });
  sharedDoubaoThrottle.reset();
});
import worker from "../worker/src/worker-entry.mjs";
import { sharedDoubaoMemo } from "../src/doubao-memo.mjs";

const encoder = new TextEncoder();
const credentials = { userId: "user", token: "token" };
const auth = { authorize: async () => credentials, reauthorize: async () => credentials };
const options = { maxConcurrency: 2, requestTimeoutMs: 1000, totalTimeoutMs: 2000 };
const deferred = () => {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
};
const sse = (text) => `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\ndata: [DONE]\n\n`;
const withFetch = async (stub, run) => {
  const original = globalThis.fetch;
  globalThis.fetch = stub;
  try { return await run(); } finally { globalThis.fetch = original; }
};
function openBody(value) {
  let cancelled = 0;
  const body = new ReadableStream({
    start(controller) { controller.enqueue(encoder.encode(value)); },
    cancel() { cancelled += 1; },
  });
  return { body, cancelled: () => cancelled };
}
const overflow = (error) => error.status === 502 && error.code === "upstream_stream_error";

test("abort wait cleans listeners promptly and observes a late rejection", async () => {
  const controller = new AbortController();
  let listeners = 0;
  const signal = controller.signal;
  const add = signal.addEventListener.bind(signal);
  const remove = signal.removeEventListener.bind(signal);
  signal.addEventListener = (...args) => { listeners += 1; return add(...args); };
  signal.removeEventListener = (...args) => { listeners -= 1; return remove(...args); };
  const waiting = waitWithSignal(new Promise(() => {}), signal);
  controller.abort();
  await assert.rejects(waiting, { name: "AbortError" });
  assert.equal(listeners, 0);
  await assert.rejects(waitWithSignal(Promise.reject(new Error("late failure")), signal), { name: "AbortError" });
});

test("malformed account payloads are 502 and explicit expired sessions stay 401", async () => {
  for (const raw of [
    "<html>nope</html>", "{}", '{"data":{}}',
    '{"message":"error"}',
    '{"message":"error","data":{"error_code":500,"description":"temporary backend error"}}',
    '{"message":"error","data":{"user_id":"123"}}',
    ...[{}, [], true, false, -1, 1.5, "true", "abc", "", "  ", Number.MAX_SAFE_INTEGER + 1]
      .flatMap((value) => ["user_id", "user_id_str"].map((key) => JSON.stringify({ data: { [key]: value } }))),
  ]) {
    await assert.rejects(fetchAccountInfo({ cookie: "sessionid=fixture", fetchImpl: async () => new Response(raw) }),
      (error) => error.status === 502 && error.code === "upstream_bad_response");
  }
  for (const status of [401, 403]) {
    await assert.rejects(fetchAccountInfo({ cookie: "sessionid=fixture", fetchImpl: async () => new Response("expired", { status }) }),
      (error) => error.status === 401 && error.code === "upstream_auth_error");
  }
});

test("plugin rejects an oversized streaming request without draining it", async () => {
  const fixture = openBody("x".repeat(33));
  const request = new Request("https://fixture.invalid/v1/chat/completions", {
    method: "POST", body: fixture.body, duplex: "half",
  });
  await assert.rejects(readAdaptedRequest(request, {
    baseURL: "https://fixture.invalid/v1", maxBodyBytes: 32, options: {},
  }), (error) => error.status === 413);
  assert.equal(fixture.cancelled(), 1);
  assert.equal(fixture.body.locked, false);
});

test("plugin cancellation interrupts a pending body read and releases its reader", async () => {
  const controller = new AbortController();
  const fixture = openBody("{");
  const request = new Request("https://fixture.invalid/v1/chat/completions", {
    method: "POST", body: fixture.body, duplex: "half", signal: controller.signal,
  });
  const reading = readAdaptedRequest(request, {
    baseURL: "https://fixture.invalid/v1", maxBodyBytes: 32, options: {},
  });
  controller.abort();
  await assert.rejects(reading, { name: "AbortError" });
  assert.equal(fixture.cancelled(), 1);
  assert.equal(fixture.body.locked, false);
});

test("shared login isolates cancellation for both the first and later waiter", async () => {
  for (const abortFirst of [true, false]) {
    const gate = deferred();
    let loginSignal;
    let calls = 0;
    const client = createHyAuth({ deviceId: "fixture", fetchImpl: async (_url, init) => {
      calls += 1;
      loginSignal = init.signal;
      await gate.promise;
      return Response.json(credentials);
    } });
    const first = new AbortController();
    const second = new AbortController();
    const a = client.authorize({ signal: first.signal });
    const b = client.authorize({ signal: second.signal });
    const cancelled = abortFirst ? a : b;
    const surviving = abortFirst ? b : a;
    (abortFirst ? first : second).abort();
    await assert.rejects(cancelled, { name: "AbortError" });
    assert.equal(loginSignal.aborted, false);
    gate.resolve();
    assert.deepEqual(await surviving, { ...credentials, expiresAt: undefined });
    assert.equal(calls, 1);
  }
});

test("pre-cancelled login never starts fetch, even with a cached token", async () => {
  let calls = 0;
  const client = createHyAuth({ deviceId: "fixture", fetchImpl: async () => { calls += 1; return Response.json(credentials); } });
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(client.authorize({ signal: controller.signal }), { name: "AbortError" });
  assert.equal(calls, 0);
  await client.authorize();
  await assert.rejects(client.authorize({ signal: controller.signal }), { name: "AbortError" });
  assert.equal(calls, 1);
});

test("shared login has an independent deadline and resets its inflight slot", async () => {
  let calls = 0;
  const client = createHyAuth({ deviceId: "fixture", loginTimeoutMs: 10, fetchImpl: async () => {
    calls += 1;
    if (calls === 1) return new Promise(() => {});
    return Response.json(credentials);
  } });
  await assert.rejects(client.authorize(), { name: "TimeoutError" });
  assert.equal((await client.authorize()).token, "token");
  assert.equal(calls, 2);
});

test("a late login response is discarded without replacing a newer cached identity", async () => {
  const gate = deferred();
  const late = openBody(JSON.stringify({ userId: "old", token: "old-token" }));
  let calls = 0;
  const client = createHyAuth({ deviceId: "fixture", loginTimeoutMs: 10, fetchImpl: async () => {
    calls += 1;
    if (calls === 1) { await gate.promise; return new Response(late.body); }
    return Response.json(credentials);
  } });
  await assert.rejects(client.authorize(), { name: "TimeoutError" });
  assert.equal((await client.authorize()).token, credentials.token);
  gate.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(late.cancelled(), 1);
  assert.equal(late.body.locked, false);
  assert.equal((await client.authorize()).token, credentials.token);
  assert.equal(calls, 2);
});

test("Hy login JSON, translation JSON, errors and unfinished SSE are byte-bounded", async () => {
  const huge = "x".repeat(LIMITS.upstreamResponseBytes + 1);
  const loginFixture = openBody(huge);
  const client = createHyAuth({ deviceId: "fixture", fetchImpl: async () => new Response(loginFixture.body) });
  await assert.rejects(client.authorize(), overflow);
  assert.equal(loginFixture.cancelled(), 1);
  assert.equal(loginFixture.body.locked, false);
  for (const type of ["application/json", "text/event-stream", "error"]) {
    const fixture = openBody(huge);
    await assert.rejects(translateSegment({ text: "hello", targetLang: "zh", auth,
      fetchImpl: async () => new Response(fixture.body, {
        status: type === "error" ? 400 : 200,
        headers: { "content-type": type },
      }),
    }), overflow);
    assert.equal(fixture.cancelled(), 1, type);
    assert.equal(fixture.body.locked, false, type);
  }
});

test("SSE terminal frame cancels the open transport and releases its lock", async () => {
  const fixture = openBody(sse("translated"));
  assert.equal((await translateSegment({ text: "hello", targetLang: "zh", auth,
    fetchImpl: async () => new Response(fixture.body, { headers: { "content-type": "text/event-stream" } }),
  })).text, "translated");
  assert.equal(fixture.cancelled(), 1);
  assert.equal(fixture.body.locked, false);
});

test("SSE terminal semantics do not depend on transport chunk boundaries", async () => {
  const delta = (text) => `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`;
  const good = delta("GOOD𠀀");
  const bad = delta("BAD");
  const stop = `data: ${JSON.stringify({ choices: [{ delta: { content: "" }, finish_reason: "stop" }] })}\n\n`;
  for (const terminal of ["data: [DONE]\n\n", stop]) {
    const wire = good + terminal + bad;
    for (const chunks of [[wire], [good, terminal + bad], [good + terminal, bad], Array.from(encoder.encode(wire), (byte) => new Uint8Array([byte]))]) {
      let cancelled = 0;
      const body = new ReadableStream({
        start(controller) {
          for (const chunk of chunks) controller.enqueue(typeof chunk === "string" ? encoder.encode(chunk) : chunk);
        },
        cancel() { cancelled += 1; },
      });
      const result = await translateSegment({ text: "hello", targetLang: "zh", auth,
        fetchImpl: async () => new Response(body, { headers: { "content-type": "text/event-stream" } }),
      });
      assert.equal(result.text, "GOOD𠀀");
      assert.equal(cancelled, 1);
      assert.equal(body.locked, false);
    }
    // An unterminated frame after a terminal marker must not be flushed at EOF.
    assert.equal((await translateSegment({ text: "hello", targetLang: "zh", auth,
      fetchImpl: async () => new Response(good + terminal + bad.trimEnd(), { headers: { "content-type": "text/event-stream" } }),
    })).text, "GOOD𠀀");
  }
});

test("SSE pending read honours cancellation and cleans up", async () => {
  const controller = new AbortController();
  const fixture = openBody("data: ");
  const started = deferred();
  const reading = translateSegment({ text: "hello", targetLang: "zh", auth, signal: controller.signal,
    fetchImpl: async () => { started.resolve(); return new Response(fixture.body, { headers: { "content-type": "text/event-stream" } }); },
  });
  await started.promise;
  controller.abort();
  await assert.rejects(reading, { name: "AbortError" });
  assert.equal(fixture.cancelled(), 1);
  assert.equal(fixture.body.locked, false);
});

test("network and 5xx failures share one retry, and discarded responses are cancelled", async () => {
  for (const reverse of [false, true]) {
    let calls = 0;
    const discarded = openBody("temporary");
    await assert.rejects(translateSegment({ text: "hello", targetLang: "zh", auth, fetchImpl: async () => {
      calls += 1;
      if ((calls === 1) === reverse) return new Response(reverse ? discarded.body : "temporary", { status: 503 });
      throw new TypeError("network failure");
    } }), (error) => ["upstream_network_error", "upstream_http_error"].includes(error.code));
    assert.equal(calls, 2);
    assert.equal(discarded.cancelled(), reverse ? 1 : 0);
  }
});

test("Hy counts padding and separators against its 40k input limit before upstream work", async () => {
  let calls = 0;
  await withFetch(async () => { calls += 1; throw new Error("unexpected"); }, async () => {
    await assert.rejects(translateHyText({ text: " ".repeat(LIMITS.hyTotalChars) + "a", target: "zh", auth, options }),
      (error) => error.status === 413);
  });
  assert.equal(calls, 0);
});

test("Hy pool preserves first failure, cancels siblings and dispatches no more units", async () => {
  // Head-room for the adaptive cap: every 429 lowers it by one, and unit "b"
  // deliberately holds its slot until it is cancelled.
  sharedThrottle.configure({ inflight: 8 });
  // Unit "a" is rate limited on every attempt: the shared throttle retries it
  // (first call plus `hyRateLimitRetries`) and only then does the 429 surface.
  // Meanwhile "b" stays in flight and must be cancelled; "c"-"e" never start.
  const sent = [];
  let cancelled = 0;
  const gate = deferred();
  await withFetch(async (_url, init) => {
    const unit = JSON.parse(init.body).source_text;
    sent.push(unit);
    if (unit === "a") { await gate.promise; return new Response("rate limited", { status: 429 }); }
    gate.resolve();
    return new Promise((_resolve, reject) => init.signal.addEventListener("abort", () => {
      cancelled += 1; reject(init.signal.reason);
    }, { once: true }));
  }, async () => {
    await assert.rejects(translateHyText({ text: "a\nb\nc\nd\ne", target: "zh", auth, options }),
      (error) => error.status === 429 && error.code === "upstream_rate_limited");
  });
  assert.equal(sent.filter((unit) => unit === "a").length, 1 + LIMITS.hyRateLimitRetries);
  assert.deepEqual([...new Set(sent)].sort(), ["a", "b"]);
  assert.equal(cancelled, 1);
});

test("Hy retries a rate-limited unit without failing its siblings", async () => {
  const attempts = new Map();
  await withFetch(async (_url, init) => {
    const unit = JSON.parse(init.body).source_text;
    const count = (attempts.get(unit) ?? 0) + 1;
    attempts.set(unit, count);
    if (unit === "b" && count <= 2) return new Response("slow down", { status: 429, headers: { "retry-after": "0" } });
    return Response.json({ translated_text: `译${unit}` });
  }, async () => {
    const out = await translateHyText({ text: "a\nb\nc", target: "zh", auth, options });
    assert.equal(out, "译a\n译b\n译c");
  });
  assert.equal(attempts.get("a"), 1);
  assert.equal(attempts.get("b"), 3);
  assert.equal(attempts.get("c"), 1);
});

test("Hy sends a repeated short unit upstream once", async () => {
  let calls = 0;
  await withFetch(async () => {
    calls += 1;
    return Response.json({ translated_text: "确定" });
  }, async () => {
    const out = await translateHyText({ text: "OK\nOK\nOK", target: "zh", auth, options });
    assert.equal(out, "确定\n确定\n确定");
  });
  assert.equal(calls, 1);
});

test("Hy enforces cumulative UTF-8 output budget before rendering", async () => {
  let calls = 0;
  await withFetch(async () => {
    calls += 1;
    return Response.json({ translated_text: "译".repeat(45_000) });
  }, async () => {
    await assert.rejects(translateHyText({ text: "a\nb", target: "zh", auth, options }), overflow);
  });
  assert.equal(calls, 2);
});

test("Worker Doubao cancels siblings and preserves the first batch failure", async () => {
  // This case is about cancellation, not retry: a 429 must fail the request at once.
  sharedDoubaoThrottle.configure({ retries: 0 });
  const gate = deferred();
  let calls = 0;
  let cancelled = 0;
  await withFetch(async (_url, init) => {
    calls += 1;
    if (calls === 1) { await gate.promise; return new Response("limited", { status: 429 }); }
    gate.resolve();
    return new Promise((_resolve, reject) => init.signal.addEventListener("abort", () => {
      cancelled += 1; reject(init.signal.reason);
    }, { once: true }));
  }, async () => {
    const request = new Request("https://fixture.invalid/v1/chat/completions", {
      method: "POST", headers: { authorization: `Bearer ${env.API_KEY}`, "content-type": "application/json" },
      body: JSON.stringify({ messages: [{ role: "user", content: Array.from({ length: 101 }, (_, i) => `hello ${i}`).join("\n") }] }),
    });
    const response = await worker.fetch(request, { ...env, DOUBAO_MAX_CONCURRENCY: "2" });
    assert.equal(response.status, 429);
    assert.equal((await response.json()).error.code, "upstream_rate_limit");
  });
  assert.equal(calls, 2);
  assert.equal(cancelled, 1);
});

test("Worker Doubao counts preserved separators in its final output limit", async () => {
  await withFetch(async () => new Response(`event: message\ndata: ${JSON.stringify({ code: 0, data: { items: [{ index: 0, res: "x".repeat(LIMITS.workerResponseBytes) }] } })}\n\n`), async () => {
    const request = new Request("https://fixture.invalid/v1/chat/completions", {
      method: "POST", headers: { authorization: `Bearer ${env.API_KEY}`, "content-type": "application/json" },
      body: JSON.stringify({ messages: [{ role: "user", content: "hello\n%%\n" }] }),
    });
    const response = await worker.fetch(request, env);
    assert.equal(response.status, 502);
    assert.equal((await response.json()).error.code, "upstream_stream_error");
  });
});

const env = { API_KEY: "fixture-api-key-123456", DOUBAO_COOKIE: "sessionid=fixture" };
const workerRequest = (model, signal) => new Request("https://fixture.invalid/v1/chat/completions", {
  method: "POST", signal,
  headers: { authorization: `Bearer ${env.API_KEY}`, "content-type": "application/json" },
  body: JSON.stringify({ model, messages: [{ role: "user", content: "hello" }] }),
});

test("Worker reports pre-cancelled Doubao and Hy requests as 499 without fetch", async () => {
  let calls = 0;
  await withFetch(async () => { calls += 1; throw new Error("unexpected"); }, async () => {
    const controller = new AbortController(); controller.abort();
    for (const model of ["doubao-translation", "hy-translation"]) {
      const response = await worker.fetch(workerRequest(model, controller.signal), env);
      assert.equal(response.status, 499);
      assert.equal((await response.json()).error.code, "request_cancelled");
    }
  });
  assert.equal(calls, 0);
});

test("Worker Hy passes a real timeout signal into the upstream fetch", async () => {
  const realTimeout = AbortSignal.timeout;
  const client = (await import(`../worker/src/worker-entry.mjs?real-timeout=${Date.now()}`)).default;
  let translationCalls = 0;
  let timedOut = false;
  AbortSignal.timeout = () => realTimeout(25);
  // Native timeout signals are unref'ed in Node, so keep this test alive until
  // the real signal fires even though the fetch fixture has no socket handle.
  const keepAlive = setInterval(() => {}, 1000);
  try {
    await withFetch(async (url, init) => {
      if (String(url).endsWith("/api/login/anon")) return Response.json(credentials);
      translationCalls += 1;
      return new Promise((_resolve, reject) => {
        const abort = () => { timedOut = true; reject(init.signal.reason); };
        if (init.signal.aborted) abort();
        else init.signal.addEventListener("abort", abort, { once: true });
      });
    }, async () => {
      const response = await client.fetch(workerRequest("hy-translation"), env);
      assert.equal(response.status, 504);
      assert.equal((await response.json()).error.code, "upstream_timeout");
    });
  } finally {
    AbortSignal.timeout = realTimeout;
    clearInterval(keepAlive);
  }
  assert.equal(timedOut, true);
  assert.equal(translationCalls, 1);
});

test("Worker Hy maps timeout, mid-flight cancellation and large output", async () => {
  const client = (await import(`../worker/src/worker-entry.mjs?fixture=${Date.now()}`)).default;
  const controller = new AbortController();
  let mode = "timeout";
  let calls = 0;
  await withFetch(async (url) => {
    if (String(url).endsWith("/api/login/anon")) return Response.json(credentials);
    calls += 1;
    if (mode === "timeout") throw new DOMException("timeout", "TimeoutError");
    if (mode === "cancel") { controller.abort(); throw new DOMException("abort", "AbortError"); }
    return Response.json({ translated_text: "译".repeat(90_000) });
  }, async () => {
    let response = await client.fetch(workerRequest("hy-translation"), env);
    assert.equal(response.status, 504);
    assert.equal((await response.json()).error.code, "upstream_timeout");
    mode = "cancel";
    response = await client.fetch(workerRequest("hy-translation", controller.signal), env);
    assert.equal(response.status, 499);
    assert.equal((await response.json()).error.code, "request_cancelled");
    mode = "large";
    response = await client.fetch(workerRequest("hy-translation"), env);
    assert.equal(response.status, 502);
    assert.equal((await response.json()).error.code, "upstream_stream_error");
  });
  assert.equal(calls, 3);
});
