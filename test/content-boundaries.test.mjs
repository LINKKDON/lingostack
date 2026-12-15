import assert from "node:assert/strict";
import { test, beforeEach } from "node:test";

import { languageFromInstruction, stripInstruction } from "../src/lang.mjs";
import { splitMerged } from "../src/units.mjs";
import { toHyLang } from "../src/hy/langs.mjs";
import { resolveHyTarget, HyTranslatePlugin, HY_BASE_URL } from "../src/hy/plugin.mjs";
import { DoubaoTranslatePlugin } from "../src/index.mjs";
import { sharedMemo } from "../src/hy/memo.mjs";
import { sharedThrottle } from "../src/hy/throttle.mjs";
import { sharedDoubaoMemo } from "../src/doubao-memo.mjs";

// The Hy memo and throttle are process-wide: start every test clean and fast.
beforeEach(() => {
  sharedDoubaoMemo.reset();
  sharedMemo.reset();
  sharedThrottle.reset();
  sharedThrottle.configure({ minIntervalMs: 0, backoffBaseMs: 1, backoffMaxMs: 5, recoverMs: 20 });
});

// Every public-path check injects fetch; no login or translation reaches a network.
async function publicCall(provider, content, { target = "en", contexts = [], headers = {}, translation } = {}) {
  sharedDoubaoMemo.reset();
  const isHy = provider === "hy";
  sharedMemo.clear(); sharedDoubaoMemo.reset(); // repeated texts across cases must reach the stubbed upstream
  const plugin = await (isHy ? HyTranslatePlugin : DoubaoTranslatePlugin)({}, {});
  const loader = await plugin.auth.loader(async () => ({
    type: "api", key: isHy ? `content-boundaries-${crypto.randomUUID()}` : "sessionid=fixture",
  }));
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (String(url).endsWith("/api/login/anon")) {
      return Response.json({ userId: "fixture-user", token: "fixture-token", maxAge: 3600 });
    }
    const body = JSON.parse(init.body);
    calls.push(body);
    if (isHy) return Response.json({ translated_text: translation ?? body.source_text });
    const items = body.raw_text.map((text, index) => ({ index, res: translation ?? text }));
    return new Response(`event: message\ndata: ${JSON.stringify({ code: 0, data: { items } })}\n\nevent: done\ndata: {"code":0}\n\n`);
  };
  try {
    const response = await loader.fetch(`${isHy ? HY_BASE_URL : "https://doubao-translation.invalid/v1"}/chat/completions`, {
      method: "POST", headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify({
        model: isHy ? "hy-translation" : "doubao-translation",
        ...(target == null ? {} : { target_lang: target }),
        messages: [...contexts.map((text) => ({ role: "system", content: text })), { role: "user", content }],
      }),
    });
    return { status: response.status, payload: await response.json(), calls };
  } finally {
    globalThis.fetch = original;
  }
}

// These ordinary headings used to lose their first line in both providers.
test("instruction stripping requires the complete translate verb", () => {
  for (const text of [
    "Translated works:\nHamlet",
    "Translated by Jane:\nHello",
    "Translator notes:\nHello",
    "Translation:\nHello",
    "Translate history:\nHamlet",
    "Translate to Japanese:",
    "Translate to Japanese:\r\n\t\n",
    "翻译成日语：",
  ]) {
    assert.deepEqual(stripInstruction(text), { instruction: "", body: text });
  }
  for (const instruction of [
    "Translate from Cantonese into English:",
    "Translate the following text into English:",
    "Please translate to English:",
  ]) {
    assert.deepEqual(stripInstruction(`${instruction}\n你好`), {
      instruction,
      body: "你好",
    });
  }
});

test("merged translations keep complete Unicode code points across cues", () => {
  const samples = ["𠀀𠀁𠀂", "😀😀", "😀", "A😀𠀀B", "𠀀，𠀁。", ""];
  for (const translation of samples) {
    for (let count = 2; count <= 8; count += 1) {
      const parts = Array.from({ length: count }, (_, index) => ({
        text: index === 0 ? "ab" : "c.",
      }));
      const pieces = splitMerged(translation, parts);
      assert.equal(pieces.length, count);
      assert.equal(pieces.join(""), translation, JSON.stringify({ translation, count, pieces }));
      assert.ok(pieces.every((piece) => piece.isWellFormed()), JSON.stringify(pieces));
    }
  }
  assert.deepEqual(splitMerged("😀😀", [{ text: "a" }, { text: "b" }, { text: "c" }]), [
    "😀", "😀", "",
  ]);
});

test("Hy language lookup never returns inherited properties", () => {
  for (const key of ["constructor", "toString", "valueOf", "__proto__", "hasOwnProperty"]) {
    assert.equal(toHyLang(key), null, key);
    assert.equal(toHyLang(`${key}-US`), null, key);
    assert.equal(resolveHyTarget({ explicit: key, fallback: "zh" }), null, key);
  }
});

test("Hy uses the directed target, not a source-language mention", () => {
  for (const source of ["Cantonese", "Traditional Chinese"]) {
    const instruction = `Translate from ${source} into English:`;
    assert.equal(languageFromInstruction(instruction), "en");
    assert.equal(resolveHyTarget({ instruction, contexts: [], fallback: "zh" }), "en");
    assert.equal(resolveHyTarget({ contexts: [instruction], fallback: "zh" }), "en");
  }
});

test("public loaders preserve ordinary headings and directive-only source text", async () => {
  for (const provider of ["doubao", "hy"]) {
    for (const text of ["Translated works:\nHamlet", "Translate history:\nHamlet", "Translate to Japanese:"]) {
      const result = await publicCall(provider, text);
      assert.equal(result.status, 200, JSON.stringify(result.payload));
      const sent = result.calls.flatMap((body) => provider === "hy" ? [body.source_text] : body.raw_text);
      assert.deepEqual(sent, text.split("\n"));
      assert.equal(result.payload.choices[0].message.content, text);
    }
  }
});

test("public Hy loader sends the directed target even when the source is Hy-native", async () => {
  for (const source of ["Cantonese", "Traditional Chinese"]) {
    const instruction = `Translate from ${source} into English:`;
    for (const fromContext of [false, true]) {
      const result = await publicCall("hy", fromContext ? "你好" : `${instruction}\n你好`, {
        target: null, contexts: fromContext ? [instruction] : [],
      });
      assert.equal(result.status, 200, JSON.stringify(result.payload));
      assert.equal(result.calls[0].target_language, "en");
      assert.equal(result.calls[0].source_text, "你好");
    }
  }
});

test("public Doubao subtitle-context response keeps complete astral characters", async () => {
  const translation = "𠀀𠀁𠀂";
  const result = await publicCall("doubao", "ab\n%%\nc.", {
    target: "zh", translation, headers: { "x-doubao-context-mode": "subtitle-context" },
  });
  assert.equal(result.status, 200, JSON.stringify(result.payload));
  assert.deepEqual(result.calls[0].raw_text, ["ab c."]);
  const output = result.payload.choices[0].message.content;
  assert.ok(output.isWellFormed());
  assert.equal(output.split("\n%%\n").join(""), translation);
});

test("public Hy loader returns 400 for prototype keys without upstream work", async () => {
  for (const target of ["constructor", "__proto__", "toString-US"]) {
    const result = await publicCall("hy", "Hello", { target });
    assert.equal(result.status, 400);
    assert.equal(result.payload.error.code, "target_lang");
    assert.match(result.payload.error.message, /zh-TR/);
    assert.deepEqual(result.calls, []);
  }
});

test("Hy target precedence preserves native codes and supported language names", () => {
  for (const [asked, expected] of [
    ["yue", "yue"], ["Cantonese", "yue"], ["粤语", "yue"],
    ["zh-TR", "zh-TR"], ["ZH-TR", "zh-TR"], ["zh-Hant", "zh-TR"],
    ["Traditional Mandarin Chinese", "zh-TR"], ["French", "fr"],
  ]) {
    assert.equal(resolveHyTarget({ explicit: asked, fallback: "zh" }), expected, asked);
    assert.equal(resolveHyTarget({ instruction: `Translate to ${asked}:`, fallback: "zh" }), expected, asked);
    assert.equal(resolveHyTarget({ contexts: [`Translate to ${asked}`], fallback: "zh" }), expected, asked);
    assert.equal(resolveHyTarget({ fallback: asked }), expected, asked);
  }
  assert.equal(resolveHyTarget({
    explicit: "ja", instruction: "Translate to Cantonese:", contexts: ["Translate to French"], fallback: "zh",
  }), "ja");
  assert.equal(resolveHyTarget({
    instruction: "Translate to English:", contexts: ["Translate to Cantonese"], fallback: "zh",
  }), "en");
  assert.equal(resolveHyTarget({ instruction: "Translate to Klingon:", fallback: "ja" }), "ja");
  assert.throws(() => resolveHyTarget({
    contexts: ["Translate to Cantonese", "Translate to English"], fallback: "zh",
  }), (error) => error.code === "invalid_request" && error.status === 400);
});
