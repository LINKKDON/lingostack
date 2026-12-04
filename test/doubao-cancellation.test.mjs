import test from "node:test";
import assert from "node:assert/strict";
import { DoubaoTranslatePlugin } from "../src/index.mjs";

const endpoint = "https://doubao-translation.invalid/v1/chat/completions";
const chat = (text) => ({
  model: "doubao-ai-translation",
  target_lang: "en",
  messages: [{ role: "user", content: text }],
});

const responseFor = (texts) => new Response(
  `event: message\ndata: ${JSON.stringify({ code: 0, data: {
    items: texts.map((text, index) => ({ index, res: text })),
  } })}\n\nevent: done\ndata: {"code":0}\n\n`,
);

async function makeLoader(options) {
  const plugin = await DoubaoTranslatePlugin({}, options);
  return plugin.auth.loader(async () => ({ type: "api", key: "sessionid=test" }));
}

test("Doubao pool cancels in-flight siblings and never dequeues after failure", async () => {
  const original = globalThis.fetch;
  let calls = 0;
  let aborted = 0;
  globalThis.fetch = async (_url, init) => {
    const call = calls++;
    if (call === 0) return new Response("bad", { status: 400 });
    return new Promise((resolve, reject) => {
      const abort = () => { aborted++; reject(init.signal.reason); };
      if (init.signal.aborted) abort();
      else init.signal.addEventListener("abort", abort, { once: true });
    });
  };
  try {
    const loader = await makeLoader({ maxConcurrency: 2, maxRetries: 0 });
    // Four batches of 50 short lines: only the first two may start.
    const text = Array.from({ length: 200 }, (_, i) => `line${i}`).join("\n");
    const response = await loader.fetch(endpoint, { method: "POST", body: JSON.stringify(chat(text)) });
    assert.equal(response.status, 502);
    assert.equal((await response.json()).error.code, "upstream_http_error");
    assert.equal(calls, 2);
    assert.equal(aborted, 1);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(calls, 2);
  } finally {
    globalThis.fetch = original;
  }
});

test("Doubao pool preserves input order when concurrent batches finish out of order", async () => {
  const original = globalThis.fetch;
  let releaseFirst;
  const firstGate = new Promise((resolve) => { releaseFirst = resolve; });
  let calls = 0;
  globalThis.fetch = async (_url, init) => {
    const texts = JSON.parse(init.body).raw_text;
    if (calls++ === 0) await firstGate;
    else releaseFirst();
    return responseFor(texts);
  };
  try {
    const loader = await makeLoader({ maxConcurrency: 2 });
    const text = Array.from({ length: 51 }, (_, i) => `line${i}`).join("\n");
    const response = await loader.fetch(endpoint, { method: "POST", body: JSON.stringify(chat(text)) });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).choices[0].message.content, text);
    assert.equal(calls, 2);
  } finally {
    globalThis.fetch = original;
  }
});
