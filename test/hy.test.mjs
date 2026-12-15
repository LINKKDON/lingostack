import { LIMITS } from "../src/limits.mjs";
// Hy (腾讯混元翻译) provider: language mapping, anonymous auth, upstream SSE,
// and the end-to-end path through the plugin's `loader.fetch`.
//
// No network: every test installs a stub as `globalThis.fetch`.

import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

import { HyTranslatePlugin, HY_BASE_URL, HY_PROVIDER } from "../src/hy/plugin.mjs";
import { createHyAuth, feedSse, createSseState, translateSegment } from "../src/hy/upstream.mjs";
import { HY_LANGS, toHyLang } from "../src/hy/langs.mjs";
import { sharedMemo } from "../src/hy/memo.mjs";
import { sharedThrottle } from "../src/hy/throttle.mjs";
import { DoubaoTranslatePlugin } from "../src/index.mjs";
import { collectTexts, planBatches, rebuild, splitUnits } from "../src/units.mjs";
import { sharedDoubaoMemo } from "../src/doubao-memo.mjs";

/* ------------------------------------------------------------------ setup */

const ORIGIN = new URL(HY_BASE_URL).origin;

// The throttle and memo are process-wide singletons: reset them per test, and
// shrink the waits so a 429 retry takes milliseconds, not seconds.
beforeEach(() => {
  sharedDoubaoMemo.reset();
  sharedMemo.reset();
  sharedThrottle.reset();
  sharedThrottle.configure({ minIntervalMs: 0, backoffBaseMs: 1, backoffMaxMs: 5, recoverMs: 20 });
});

function withFetch(stub, fn) {
  // Each call starts from an empty memo: these tests send the same text again
  // and expect to see it reach the (stubbed) upstream every time.
  sharedMemo.clear(); sharedDoubaoMemo.reset();
  const original = globalThis.fetch;
  globalThis.fetch = stub;
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      globalThis.fetch = original;
    });
}

const loginResponse = (body = { userId: "u1", token: "t1", maxAge: 3600 }) =>
  Response.json(body);

/** One SSE frame per delta, then `[DONE]`. */
const sseBody = (pieces) =>
  pieces.map((p) => `data: ${JSON.stringify({ choices: [{ delta: { content: p } }] })}\n\n`).join("") +
  "data: [DONE]\n\n";

/** Stub that answers the anonymous login and echoes every unit as `译[...]`. */
function upstream({ seen = [], loginStatus = 200 } = {}) {
  return async (url, init) => {
    const href = String(url);
    if (href.endsWith("/api/login/anon")) {
      if (loginStatus !== 200) return new Response("nope", { status: loginStatus });
      return loginResponse();
    }
    const body = JSON.parse(init.body);
    seen.push(body);
    return new Response(sseBody([`译[${body.source_text}]`]), {
      headers: { "content-type": "text/event-stream" },
    });
  };
}

async function harness(options = {}, key = "device-1") {
  const plugin = await HyTranslatePlugin({}, options);
  const loader = await plugin.auth.loader(async () => ({ type: "api", key }));
  return { plugin, loader };
}

const chat = (content, extra = {}) => ({
  model: "hy-translation",
  messages: [{ role: "user", content }],
  ...extra,
});

/* ---------------------------------------------------------------- langs */

test("toHyLang maps the plugin's tags onto the upstream's 38 codes", () => {
  assert.equal(HY_LANGS.length, 38);
  assert.equal(toHyLang("zh"), "zh");
  assert.equal(toHyLang("en"), "en");
  assert.equal(toHyLang("en-US"), "en");
  assert.equal(toHyLang("zh-Hant"), "zh-TR");
  assert.equal(toHyLang("zh-TW"), "zh-TR");
  assert.equal(toHyLang("zh-HK"), "zh-TR");
  assert.equal(toHyLang("pt-BR"), "pt");
  assert.equal(toHyLang("es-ES"), "es");
  assert.equal(toHyLang("tl"), "fil");
  assert.equal(toHyLang("in"), "id");
  assert.equal(toHyLang("nb"), null);
  assert.equal(toHyLang("xx-YY"), null);
});

/* ----------------------------------------------------------------- auth */

test("concurrent authorize calls share one anonymous login", async () => {
  let logins = 0;
  const stub = async (url) => {
    logins += 1;
    return loginResponse({ userId: "u", token: "t", maxAge: 60 });
  };
  await withFetch(stub, async () => {
    const client = createHyAuth({ deviceId: "dev" });
    const results = await Promise.all(Array.from({ length: 10 }, () => client.authorize()));
    assert.equal(logins, 1);
    assert.equal(results[0].token, "t");
  });
});

test("maxAge is seconds and a missing maxAge never expires", async () => {
  const before = Date.now();
  await withFetch(
    async () => loginResponse({ userId: "u", token: "t", maxAge: 120 }),
    async () => {
      const client = createHyAuth({ deviceId: "dev" });
      const auth = await client.authorize();
      assert.ok(auth.expiresAt >= before + 119_000);
      assert.ok(auth.expiresAt <= Date.now() + 121_000);
    },
  );
  await withFetch(
    async () => loginResponse({ userId: "u", token: "t" }),
    async () => {
      const client = createHyAuth({ deviceId: "dev" });
      assert.equal((await client.authorize()).expiresAt, undefined);
    },
  );
});

/* ------------------------------------------------------------- upstream */

test("translateSegment assembles SSE frames and reports the detected language", async () => {
  const stub = async (url, init) => {
    if (String(url).endsWith("/api/login/anon")) return loginResponse();
    const body = JSON.parse(init.body);
    assert.equal(body.target_language, "zh");
    assert.equal(body.scene, "web_auto");
    assert.equal(body.style, undefined);
    return new Response(
      `data: ${JSON.stringify({ choices: [{ delta: { content: "你" } }] })}\n\n` +
        `data: ${JSON.stringify({ choices: [{ delta: { content: "好" } }], detected_language: "en" })}\n\n` +
        "data: [DONE]\n\n",
      { headers: { "content-type": "text/event-stream" } },
    );
  };
  await withFetch(stub, async () => {
    const auth = createHyAuth({ deviceId: "dev" });
    const result = await translateSegment({ text: "hello", targetLang: "zh", auth });
    assert.equal(result.text, "你好");
    assert.equal(result.detected, "en");
  });
});

test("translateSegment falls back to the JSON envelope", async () => {
  const stub = async (url) => {
    if (String(url).endsWith("/api/login/anon")) return loginResponse();
    return Response.json({ translated_text: "你好", detected_language: "en" });
  };
  await withFetch(stub, async () => {
    const auth = createHyAuth({ deviceId: "dev" });
    const result = await translateSegment({ text: "hello", targetLang: "zh", auth });
    assert.equal(result.text, "你好");
  });
});

test("a rejected token is retried once with a fresh login", async () => {
  let logins = 0;
  let calls = 0;
  const stub = async (url, init) => {
    if (String(url).endsWith("/api/login/anon")) {
      logins += 1;
      return loginResponse({ userId: `u${logins}`, token: `t${logins}`, maxAge: 60 });
    }
    calls += 1;
    if (calls === 1) return new Response("expired", { status: 401 });
    assert.equal(init.headers["x-token"], "t2");
    return new Response(sseBody(["ok"]), { headers: { "content-type": "text/event-stream" } });
  };
  await withFetch(stub, async () => {
    const auth = createHyAuth({ deviceId: "dev" });
    assert.equal((await translateSegment({ text: "a", targetLang: "zh", auth })).text, "ok");
    assert.equal(logins, 2);
  });
});

test("a persistent 401 becomes a sign-in error; empty output is not success", async () => {
  const stub = async (url) => {
    if (String(url).endsWith("/api/login/anon")) return loginResponse();
    return new Response("expired", { status: 401 });
  };
  await withFetch(stub, async () => {
    const auth = createHyAuth({ deviceId: "dev" });
    await assert.rejects(
      () => translateSegment({ text: "a", targetLang: "zh", auth }),
      (error) => error.code === "sign_in_expired" && error.status === 401,
    );
  });

  const emptyStub = async (url) => {
    if (String(url).endsWith("/api/login/anon")) return loginResponse();
    return new Response("data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
  };
  await withFetch(emptyStub, async () => {
    const auth = createHyAuth({ deviceId: "dev-empty" });
    await assert.rejects(
      () => translateSegment({ text: "a", targetLang: "zh", auth }),
      (error) => error.code === "empty_translation",
    );
  });
});

test("feedSse keeps a partial frame across chunks", () => {
  const state = createSseState();
  const frame = `data: ${JSON.stringify({ choices: [{ delta: { content: "x" } }] })}\n\n`;
  feedSse(state, frame.slice(0, 10));
  assert.equal(state.text, "");
  feedSse(state, frame.slice(10));
  assert.equal(state.text, "x");
});

/* --------------------------------------------------------------- batches */

test("a 12000-character unit is rejected, not silently truncated", async () => {
  const { loader } = await harness();
  const response = await withFetch(upstream(), () =>
    loader.fetch(`${HY_BASE_URL}/chat/completions`, {
      method: "POST",
      body: JSON.stringify(chat("汉".repeat(12000))),
    }),
  );
  assert.equal(response.status, 413);
});

test("planBatches splits on the `chars` budget", () => {
  const texts = ["a".repeat(6000), "b".repeat(6000)];
  assert.equal(planBatches(texts, { chars: 10000 }).length, 2);
  // `maxChars` is not a real option: the default 10,000 budget still applies.
  assert.equal(planBatches(texts, { maxChars: 20000 }).length, 2);
  assert.equal(planBatches(texts, { chars: 20000 }).length, 1);
});

test("blank lines and `%%` survive the round trip", () => {
  const text = "a\r\n\r\nb\n%%\nc";
  const segments = splitUnits(text);
  const texts = collectTexts(segments);
  const rebuilt = rebuild(segments, texts.map((t) => `译[${t}]`));
  assert.ok(rebuilt.includes("\r\n\r\n"));
  assert.ok(rebuilt.includes("\n%%\n"));
});

/* ------------------------------------------------------------- end-to-end */

test("the plugin declares a second provider and keeps Doubao untouched", async () => {
  const plugin = await HyTranslatePlugin({}, {});
  assert.equal(plugin.auth.provider, HY_PROVIDER);
  assert.ok(!plugin.auth.single, "Hy must allow several anonymous keys, so auth.single stays unset");
  const cfg = {};
  await plugin.config(cfg);
  assert.ok(cfg.provider[HY_PROVIDER]);
  assert.equal(cfg.provider[HY_PROVIDER].api, HY_BASE_URL);
  assert.deepEqual(Object.keys(plugin.provider.models ? await plugin.provider.models({ models: { "hy-translation": 1 } }) : {}), ["hy-translation"]);
  assert.notEqual(HyTranslatePlugin, DoubaoTranslatePlugin);
});

test("host shape: one module, two provider functions, default stays Doubao", async () => {
  const mod = await import("../src/index.mjs");
  assert.equal(typeof mod.default, "function");
  assert.equal(mod.default, mod.DoubaoTranslatePlugin);
  // magpie's servers() keeps every exported function of the entry module.
  const fns = new Set(Object.values(mod).filter((value) => typeof value === "function"));
  assert.equal(fns.size, 2);
  assert.deepEqual(fns, new Set([mod.DoubaoTranslatePlugin, mod.HyTranslatePlugin]));
});

test("transport: one retry on a 5xx or a network failure, none on 429", async () => {
  const calls = [];
  const flaky = (failures, failure) => async (url) => {
    if (String(url).endsWith("/api/login/anon")) return loginResponse();
    calls.push(1);
    if (calls.length <= failures) return failure();
    return new Response(sseBody(["译"]), { headers: { "content-type": "text/event-stream" } });
  };
  const ok = await withFetch(flaky(1, () => new Response("boom", { status: 500 })), async () => {
    const { loader } = await harness();
    return loader.fetch(`${HY_BASE_URL}/chat/completions`, {
      method: "POST",
      body: JSON.stringify(chat("hi")),
    });
  });
  assert.equal(ok.status, 200);
  assert.equal(calls.length, 2);

  calls.length = 0;
  const network = await withFetch(flaky(1, () => { throw new TypeError("socket reset"); }), async () => {
    const { loader } = await harness();
    return loader.fetch(`${HY_BASE_URL}/chat/completions`, {
      method: "POST",
      body: JSON.stringify(chat("hi")),
    });
  });
  assert.equal(network.status, 200);
  assert.equal(calls.length, 2);

  calls.length = 0;
  const limited = await withFetch(
    flaky(9, () => new Response("slow down", { status: 429 })),
    async () => {
      const { loader } = await harness();
      return loader.fetch(`${HY_BASE_URL}/chat/completions`, {
        method: "POST",
        body: JSON.stringify(chat("hi")),
      });
    },
  );
  assert.equal(limited.status, 429);
  // The transport itself never retries a 429; the shared throttle does: the
  // first call plus `hyRateLimitRetries` (3) retries, then the 429 surfaces.
  assert.equal(calls.length, 4);
  assert.ok(limited.headers.get("retry-after"));
});

test("model ids: the alias is accepted and echoed back", async () => {
  const { loader } = await harness();
  const call = (model) =>
    loader.fetch(`${HY_BASE_URL}/chat/completions`, {
      method: "POST",
      body: JSON.stringify({ model, messages: [{ role: "user", content: "你好" }] }),
    });
  const alias = await withFetch(upstream(), () => call("hy"));
  assert.equal(alias.status, 200);
  assert.equal((await alias.json()).model, "hy");
  const bad = await withFetch(upstream(), () => call("openai/unknown"));
  assert.equal(bad.status, 404);
  assert.match(await bad.text(), /Unsupported model\. Use one of: hy-translation/);
  const good = await withFetch(upstream(), () => call("openai/hy-translation"));
  // Hosts that join provider and model with a colon instead of a slash.
  const colon = await withFetch(upstream(), () => call("txhy-translate:hy-translation"));
  assert.equal(colon.status, 200);
  assert.equal(good.status, 200);
  // Whitespace means "no id", exactly as `resolveEngine` reads it.
  const blank = await withFetch(upstream(), () => call("   "));
  assert.equal(blank.status, 200);
});

test("options: Hy reads namespaced keys and never the Doubao ones", async () => {
  const shared = { maxConcurrency: 1, requestTimeoutMs: 45000, targetLang: "ja" };
  const doubao = await DoubaoTranslatePlugin({}, shared);
  const hy = await HyTranslatePlugin({}, shared);
  assert.equal(doubao.auth.maxConcurrency, 1);
  // The plain names belong to Doubao; Hy keeps its own defaults.
  assert.equal(hy.auth.maxConcurrency, LIMITS.hyDefaultConcurrency);
  const own = await HyTranslatePlugin({}, { hyMaxConcurrency: 3, hyTargetLang: "yue" });
  assert.equal(own.auth.maxConcurrency, 3);
  const wide = await HyTranslatePlugin({}, { hyMaxConcurrency: 16 });
  assert.equal(wide.auth.maxConcurrency, 16);
  // Out of range falls back rather than throwing: the host awaits every
  // provider in one loop, so a throw here would drop both of them.
  const tooWide = await HyTranslatePlugin({}, { hyMaxConcurrency: 17 });
  assert.equal(tooWide.auth.maxConcurrency, LIMITS.hyDefaultConcurrency);
});

test("a bad package option cannot throw at construction time", async () => {
  // The host calls every provider function of a package in one loop; a throw
  // here would drop both providers, so unknown values fall back instead.
  const doubao = await DoubaoTranslatePlugin({}, { targetLang: "xx-YY", scene: 99 });
  assert.ok(doubao.auth && doubao.config);
  const hy = await HyTranslatePlugin({}, { hyTargetLang: "xx-YY" });
  assert.ok(hy.auth && hy.config);
});

test("chat completions: one request per unit, JSON response", async () => {
  const seen = [];
  const { loader } = await harness();
  const response = await withFetch(upstream({ seen }), () =>
    loader.fetch(`${HY_BASE_URL}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(chat("你好\n\n世界", { target_lang: "en" })),
    }),
  );
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.choices[0].message.content, "译[你好]\n\n译[世界]");
  assert.deepEqual(seen.map((b) => b.target_language), ["en", "en"]);
  assert.deepEqual(seen.map((b) => b.source_text), ["你好", "世界"]);
});

test("streaming: a single content delta, usage frame and [DONE]", async () => {
  const { loader } = await harness();
  const response = await withFetch(upstream(), () =>
    loader.fetch(`${HY_BASE_URL}/chat/completions`, {
      method: "POST",
      body: JSON.stringify(
        chat("hi", { stream: true, stream_options: { include_usage: true }, target_lang: "zh" }),
      ),
    }),
  );
  const text = await response.text();
  assert.equal(text.match(/"content":/g)?.length, 1);
  assert.ok(text.includes('"usage"'));
  assert.ok(text.trimEnd().endsWith("[DONE]"));
});

test("an unsupported target language answers 400 and lists the 38 codes", async () => {
  const { loader } = await harness();
  const response = await withFetch(upstream(), () =>
    loader.fetch(`${HY_BASE_URL}/chat/completions`, {
      method: "POST",
      body: JSON.stringify(chat("hi", { target_lang: "nb" })),
    }),
  );
  assert.equal(response.status, 400);
  const payload = await response.json();
  assert.match(payload.error.message, /zh-TR/);
  assert.equal(payload.error.code, "target_lang");
});

test("a client hang-up is a 499", async () => {
  const { loader } = await harness();
  const response = await loader.fetch(`${HY_BASE_URL}/chat/completions`, {
    method: "POST",
    body: JSON.stringify(chat("hi")),
    signal: AbortSignal.abort(),
  });
  assert.equal(response.status, 499);
});

test("Hy-native codes survive the shared resolver: yue and zh-TR are not folded to zh", async () => {
  for (const [asked, expected] of [
    ["yue", "yue"],
    ["Cantonese", "yue"],
    ["粤语", "yue"],
    ["zh-TR", "zh-TR"],
    ["zh-TW", "zh-TR"],
    ["zh-Hant", "zh-TR"],
  ]) {
    const seen = [];
    const { loader } = await harness({}, `dev-${asked}`);
    const response = await withFetch(upstream({ seen }), () =>
      loader.fetch(`${HY_BASE_URL}/chat/completions`, {
        method: "POST",
        body: JSON.stringify(chat("hi", { target_lang: asked })),
      }),
    );
    assert.equal(response.status, 200, asked);
    assert.equal(seen[0].target_language, expected, asked);
  }
});

test("a unit keeps its own leading and trailing whitespace", async () => {
  const seen = [];
  const { loader } = await harness();
  const response = await withFetch(upstream({ seen }), () =>
    loader.fetch(`${HY_BASE_URL}/chat/completions`, {
      method: "POST",
      body: JSON.stringify(chat("  a  \n\n  b  ", { target_lang: "zh" })),
    }),
  );
  assert.equal(seen.map((b) => b.source_text).join("|"), "a|b");
  const payload = await response.json();
  assert.equal(payload.choices[0].message.content, "  译[a]  \n\n  译[b]  ");
});

test("an empty JSON translation is a 502, not a sign-in failure", async () => {
  const stub = async (url) => {
    if (String(url).endsWith("/api/login/anon")) return loginResponse();
    return Response.json({ translated_text: "" });
  };
  const { loader } = await harness({}, "dev-empty-json");
  const response = await withFetch(stub, () =>
    loader.fetch(`${HY_BASE_URL}/chat/completions`, {
      method: "POST",
      body: JSON.stringify(chat("hi", { target_lang: "zh" })),
    }),
  );
  assert.equal(response.status, 502);
  assert.equal((await response.json()).error.code, "empty_translation");
});

test("a transport failure is a 502, not a 500", async () => {
  const stub = async (url) => {
    if (String(url).endsWith("/api/login/anon")) return loginResponse();
    throw new TypeError("fetch failed");
  };
  const { loader } = await harness({}, "dev-net");
  const response = await withFetch(stub, () =>
    loader.fetch(`${HY_BASE_URL}/chat/completions`, {
      method: "POST",
      body: JSON.stringify(chat("hi", { target_lang: "zh" })),
    }),
  );
  assert.equal(response.status, 502);
  assert.equal((await response.json()).error.code, "upstream_network_error");
});

test("429 keeps its status", async () => {
  const stub = async (url) => {
    if (String(url).endsWith("/api/login/anon")) return loginResponse();
    return new Response("slow down", { status: 429 });
  };
  const { loader } = await harness({}, "dev-429");
  const response = await withFetch(stub, () =>
    loader.fetch(`${HY_BASE_URL}/chat/completions`, {
      method: "POST",
      body: JSON.stringify(chat("hi", { target_lang: "zh" })),
    }),
  );
  assert.equal(response.status, 429);
  assert.equal((await response.json()).error.code, "upstream_rate_limited");
});

test("usage stays renderable when signed out", async () => {
  const plugin = await HyTranslatePlugin({}, {});
  const usage = await plugin.auth.usage(async () => ({ type: "api", key: "" }));
  assert.equal(usage.plan, "匿名（未登录）");
  assert.deepEqual(usage.windows, []);
});

test("a login transport failure is a 502 sign_in_failed, not a 500", async () => {
  const stub = async () => {
    throw new TypeError("fetch failed");
  };
  const { loader } = await harness({}, "dev-login-net");
  const response = await withFetch(stub, () =>
    loader.fetch(`${HY_BASE_URL}/chat/completions`, {
      method: "POST",
      body: JSON.stringify(chat("hi", { target_lang: "zh" })),
    }),
  );
  assert.equal(response.status, 502);
  assert.equal((await response.json()).error.code, "sign_in_failed");
});

test("a stream read failure is a 502 upstream_network_error", async () => {
  const stub = async (url) => {
    if (String(url).endsWith("/api/login/anon")) return loginResponse();
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"a"}}]}\n\n'));
        controller.error(new TypeError("socket reset"));
      },
    });
    return new Response(body, { headers: { "content-type": "text/event-stream" } });
  };
  const { loader } = await harness({}, "dev-stream-net");
  const response = await withFetch(stub, () =>
    loader.fetch(`${HY_BASE_URL}/chat/completions`, {
      method: "POST",
      body: JSON.stringify(chat("hi", { target_lang: "zh" })),
    }),
  );
  assert.equal(response.status, 502);
  assert.equal((await response.json()).error.code, "upstream_network_error");
});

test("a final SSE frame without a blank-line terminator is still read", async () => {
  const stub = async (url) => {
    if (String(url).endsWith("/api/login/anon")) return loginResponse();
    return new Response('data: {"choices":[{"delta":{"content":"hello"}}]}', {
      headers: { "content-type": "text/event-stream" },
    });
  };
  const { loader } = await harness({}, "dev-eof");
  const response = await withFetch(stub, () =>
    loader.fetch(`${HY_BASE_URL}/chat/completions`, {
      method: "POST",
      body: JSON.stringify(chat("hi", { target_lang: "zh" })),
    }),
  );
  assert.equal(response.status, 200);
  assert.equal((await response.json()).choices[0].message.content, "hello");
});

test("every language source keeps Hy-native codes and case-insensitive spelling", async () => {
  const cases = [
    [{}, "zh-tr", "zh-TR"],
    [{ targetLang: "yue" }, null, "yue"],
    [{}, "ZH-TR", "zh-TR"],
  ];
  for (const [options, asked, expected] of cases) {
    const seen = [];
    const { loader } = await harness(options, `dev-${expected}-${asked ?? "opt"}`);
    const response = await withFetch(upstream({ seen }), () =>
      loader.fetch(`${HY_BASE_URL}/chat/completions`, {
        method: "POST",
        body: JSON.stringify(chat("hi", asked ? { target_lang: asked } : {})),
      }),
    );
    assert.equal(response.status, 200);
    assert.equal(seen[0].target_language, expected);
  }

  for (const messages of [
    [{ role: "user", content: "Translate to yue: 你好" }],
    [
      { role: "system", content: "Translate to Cantonese" },
      { role: "user", content: "你好" },
    ],
  ]) {
    const seen = [];
    const { loader } = await harness({}, `dev-hint-${seen.length}-${messages.length}`);
    const response = await withFetch(upstream({ seen }), () =>
      loader.fetch(`${HY_BASE_URL}/chat/completions`, {
        method: "POST",
        body: JSON.stringify({ model: "hy-translation", messages }),
      }),
    );
    assert.equal(response.status, 200);
    assert.equal(seen[0].target_language, "yue", messages[0].content);
  }
});

test("a user instruction beats a Hy-native hint in the system context", async () => {
  const seen = [];
  const { loader } = await harness({}, "dev-priority");
  const response = await withFetch(upstream({ seen }), () =>
    loader.fetch(`${HY_BASE_URL}/chat/completions`, {
      method: "POST",
      body: JSON.stringify({
        model: "hy-translation",
        messages: [
          { role: "system", content: "Translate to Cantonese" },
          { role: "user", content: "Translate to English:\nhello" },
        ],
      }),
    }),
  );
  assert.equal(response.status, 200);
  assert.equal(seen[0].target_language, "en");
});

test("an unknown explicit language is a 400 that lists Hy's codes", async () => {
  const { loader } = await harness();
  const response = await withFetch(upstream(), () =>
    loader.fetch(`${HY_BASE_URL}/chat/completions`, {
      method: "POST",
      body: JSON.stringify(chat("hi", { target_lang: "xx-YY" })),
    }),
  );
  assert.equal(response.status, 400);
  const payload = await response.json();
  assert.equal(payload.error.code, "target_lang");
  assert.match(payload.error.message, /zh-TR（繁体中文）/);
  assert.match(payload.error.message, /yue（粤语）/);
});

test("a request to a foreign origin is refused before any login", async () => {
  const { loader } = await harness();
  let calls = 0;
  const response = await withFetch(
    async () => {
      calls += 1;
      return loginResponse();
    },
    () => loader.fetch("https://example.com/v1/chat/completions", { method: "POST", body: "{}" }),
  );
  assert.equal(response.status, 400);
  assert.equal(calls, 0);
  assert.equal(new URL(HY_BASE_URL).origin, ORIGIN);
});

test("Hy default concurrency never exceeds the process-wide in-flight cap", () => {
  assert.ok(LIMITS.hyDefaultConcurrency >= 1);
  assert.ok(LIMITS.hyDefaultConcurrency <= LIMITS.hyInflight);
});

test("each Hy login mints a fresh device id, so several anonymous keys can coexist", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async (url) =>
    String(url).endsWith("/api/login/anon")
      ? Response.json({ userId: "u", token: "t", maxAge: 3600 })
      : new Response("unexpected", { status: 500 });
  try {
    const plugin = await HyTranslatePlugin({}, {});
    const method = plugin.auth.methods[0];
    const first = await method.authorize({});
    const second = await method.authorize({});
    assert.equal(first.type, "success");
    assert.equal(second.type, "success");
    assert.notEqual(first.key, second.key);
    assert.equal(first.metadata.deviceId, first.key);
    assert.equal(second.metadata.deviceId, second.key);
  } finally {
    globalThis.fetch = original;
  }
});

test("Hy in-flight cap is 8 and the default stays 6", () => {
  assert.equal(LIMITS.hyInflight, 8);
  assert.equal(LIMITS.hyDefaultConcurrency, 6);
});
