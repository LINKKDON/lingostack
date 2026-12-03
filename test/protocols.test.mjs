// Tests for src/protocols.mjs: path routing, request adaptation, capability
// rejection and the chat-completion JSON / SSE shapes. This package speaks one
// protocol (OpenAI Chat Completions); anything else is a 400.

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  PROTOCOLS,
  protocolOf,
  adaptRequest,
  checkCapabilities,
  renderResponse,
  renderStream,
} from "../src/protocols.mjs";
import { ServiceError } from "../src/errors.mjs";

/* ---------------------------------------------------------------- helpers */

/** Split a complete SSE body into `{ event, data }` frames. */
function frames(sse) {
  return sse
    .split("\n\n")
    .filter((block) => block.trim() !== "")
    .map((block) => {
      const line = block.split("\n").find((entry) => entry.startsWith("data: "));
      const data = line.slice(6);
      return { data: data === "[DONE]" ? "[DONE]" : JSON.parse(data), raw: block };
    });
}

function assertServiceError(fn, { status, code, param } = {}) {
  let caught;
  try {
    fn();
  } catch (error) {
    caught = error;
  }
  assert.ok(caught instanceof ServiceError, `expected a ServiceError, got ${caught}`);
  if (status !== undefined) assert.equal(caught.status, status);
  if (code !== undefined) assert.equal(caught.code, code);
  if (param !== undefined) assert.equal(caught.param, param);
  return caught;
}

const headers = (entries = {}) => new Headers(entries);

/* ------------------------------------------------------------- protocolOf */

test("protocolOf maps the one canonical path", () => {
  assert.equal(protocolOf("/v1/chat/completions"), "openai-chat");
  assert.deepEqual(Object.keys(PROTOCOLS), ["/v1/chat/completions"]);
});

test("protocolOf tolerates trailing slashes, query strings and fragments", () => {
  assert.equal(protocolOf("/v1/chat/completions/"), "openai-chat");
  assert.equal(protocolOf("/v1/chat/completions?stream=true"), "openai-chat");
  assert.equal(protocolOf("/v1/chat/completions#frag"), "openai-chat");
});

test("protocolOf returns null for anything else", () => {
  for (const path of ["/v1/responses", "/v1/messages", "/v1/embeddings", "/", "", null, 7]) {
    assert.equal(protocolOf(path), null, `expected null for ${String(path)}`);
  }
});

/* ------------------------------------------------------------ adaptRequest */

test("adapts a string content request", () => {
  const request = adaptRequest("openai-chat", {
    model: "doubao-ai-translation",
    messages: [
      { role: "system", content: "Be terse." },
      { role: "user", content: "Hello" },
    ],
  });
  assert.equal(request.protocol, "openai-chat");
  assert.equal(request.model, "doubao-ai-translation");
  assert.equal(request.text, "Hello");
  assert.deepEqual(request.contexts, ["Be terse."]);
  assert.equal(request.instructions, null);
  assert.equal(request.stream, false);
  assert.equal(request.includeUsage, false);
});

test("adapts an array content request and joins text parts", () => {
  const request = adaptRequest("openai-chat", {
    messages: [{ role: "user", content: [{ type: "text", text: "a" }, { type: "text", text: "b" }] }],
  });
  assert.equal(request.text, "ab");
});

test("missing user message is unsupported_input", () => {
  assertServiceError(
    () => adaptRequest("openai-chat", { messages: [{ role: "system", content: "x" }] }),
    { status: 400, code: "unsupported_input" },
  );
});

test("empty message list is invalid_request", () => {
  assertServiceError(() => adaptRequest("openai-chat", { messages: [] }), {
    status: 400,
    code: "invalid_request",
  });
});

test("non-text content parts are unsupported_input", () => {
  assertServiceError(
    () =>
      adaptRequest("openai-chat", {
        messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: "x" } }] }],
      }),
    { status: 400, code: "unsupported_input" },
  );
});

test("tools are rejected as unsupported_feature", () => {
  assertServiceError(
    () => adaptRequest("openai-chat", { messages: [{ role: "user", content: "x" }], tools: [{}] }),
    { status: 400, code: "unsupported_feature", param: "tools" },
  );
});

test("an unknown protocol is rejected", () => {
  assertServiceError(
    () => adaptRequest("openai-responses", { messages: [{ role: "user", content: "x" }] }),
    { status: 400, code: "invalid_request", param: "protocol" },
  );
});

/* ----------------------------------------------------------------- target */

test("target is returned raw from body.target_lang, never normalized", () => {
  const request = adaptRequest("openai-chat", {
    messages: [{ role: "user", content: "x" }],
    target_lang: "zh-TW",
  });
  assert.equal(request.target, "zh-TW");
});

test("target falls back to the x-doubao-target-lang header", () => {
  const request = adaptRequest(
    "openai-chat",
    { messages: [{ role: "user", content: "x" }] },
    { headers: headers({ "x-doubao-target-lang": "ja" }) },
  );
  assert.equal(request.target, "ja");
});

test("body.target_lang wins over the header", () => {
  const request = adaptRequest(
    "openai-chat",
    { messages: [{ role: "user", content: "x" }], target_lang: "ko" },
    { headers: headers({ "x-doubao-target-lang": "ja" }) },
  );
  assert.equal(request.target, "ko");
});

test("headers work as a plain object too (case-insensitive)", () => {
  const request = adaptRequest(
    "openai-chat",
    { messages: [{ role: "user", content: "x" }] },
    { headers: { "X-Doubao-Target-Lang": "fr" } },
  );
  assert.equal(request.target, "fr");
});

/* ------------------------------------------------------------ contextMode */

test("contextMode accepts the three modes and rejects anything else", () => {
  for (const mode of ["default", "subtitle", "subtitle-context"]) {
    const request = adaptRequest(
      "openai-chat",
      { messages: [{ role: "user", content: "x" }] },
      { headers: headers({ "x-doubao-context-mode": mode }) },
    );
    assert.equal(request.contextMode, mode);
  }
  assertServiceError(
    () =>
      adaptRequest(
        "openai-chat",
        { messages: [{ role: "user", content: "x" }] },
        { headers: headers({ "x-doubao-context-mode": "nope" }) },
      ),
    { status: 400, code: "invalid_request" },
  );
});

/* ------------------------------------------------------------------ scene */

test("scene comes from body, then header, then options, and validates 1-6", () => {
  const body = { messages: [{ role: "user", content: "x" }] };
  assert.equal(adaptRequest("openai-chat", { ...body, doubao_scene: 2 }, { options: { scene: 5 } }).scene, 2);
  assert.equal(
    adaptRequest("openai-chat", body, { headers: headers({ "x-doubao-scene": "3" }), options: { scene: 5 } }).scene,
    3,
  );
  assert.equal(adaptRequest("openai-chat", body, { options: { scene: 4 } }).scene, 4);
  assert.equal(adaptRequest("openai-chat", body).scene, null);
  assertServiceError(() => adaptRequest("openai-chat", { ...body, doubao_scene: 7 }), {
    status: 400,
    code: "invalid_request",
    param: "doubao_scene",
  });
});

/* ------------------------------------------------------- stream/includeUsage */

test("stream and includeUsage are read from the body", () => {
  const request = adaptRequest("openai-chat", {
    messages: [{ role: "user", content: "x" }],
    stream: true,
    stream_options: { include_usage: true },
  });
  assert.equal(request.stream, true);
  assert.equal(request.includeUsage, true);
});

/* -------------------------------------------------------- checkCapabilities */

test("checkCapabilities rejects every unsupported field with the field name", () => {
  const cases = {
    tools: [{}],
    functions: [{}],
    function_call: { name: "x" },
    conversation: "conv_1",
    reasoning: { effort: "low" },
    reasoning_effort: "low",
    background: true,
    audio: { voice: "x" },
    prediction: { type: "content" },
    prompt: { id: "p" },
    tool_choice: "auto",
    modalities: ["audio"],
    response_format: { type: "json_object" },
  };
  for (const [field, value] of Object.entries(cases)) {
    assertServiceError(() => checkCapabilities({ [field]: value }), {
      status: 400,
      code: "unsupported_feature",
      param: field,
    });
  }
  assertServiceError(() => checkCapabilities({ n: 2 }), { status: 400, code: "unsupported_feature", param: "n" });
  assertServiceError(() => checkCapabilities({ thinking: { type: "enabled" } }), {
    status: 400,
    code: "unsupported_feature",
    param: "thinking",
  });
});

test("checkCapabilities allows the no-op values", () => {
  for (const body of [
    {},
    { tool_choice: "none" },
    { n: 1 },
    { modalities: ["text"] },
    { response_format: { type: "text" } },
    { thinking: { type: "disabled" } },
  ]) {
    assert.doesNotThrow(() => checkCapabilities(body), JSON.stringify(body));
  }
});

test("checkCapabilities rejects tool fields carried on a message", () => {
  assertServiceError(() => checkCapabilities({ messages: [{ role: "assistant", tool_calls: [{}] }] }), {
    status: 400,
    code: "unsupported_feature",
    param: "tool_calls",
  });
});

/* -------------------------------------------------------------- renderResponse */

test("renderResponse: openai-chat shape", () => {
  const body = renderResponse("openai-chat", { id: "chatcmpl_test", model: "doubao-ai-translation", content: "你好" });
  assert.deepEqual(body, {
    id: "chatcmpl_test",
    object: "chat.completion",
    created: body.created,
    model: "doubao-ai-translation",
    choices: [{ index: 0, message: { role: "assistant", content: "你好" }, finish_reason: "stop" }],
    usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
  });
  assert.ok(Number.isInteger(body.created));
});

test("renderResponse: ids are generated when omitted and are chatcmpl-prefixed", () => {
  assert.match(renderResponse("openai-chat", { content: "x" }).id, /^chatcmpl_/);
});

test("renderResponse: usage overrides win", () => {
  const usage = { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 };
  assert.deepEqual(renderResponse("openai-chat", { content: "x", usage }).usage, usage);
});

test("renderResponse: content is coerced to a string and rejects unknown protocols", () => {
  assert.equal(renderResponse("openai-chat", { content: null }).choices[0].message.content, "");
  assert.equal(renderResponse("openai-chat", { content: 42 }).choices[0].message.content, "42");
  assertServiceError(() => renderResponse("nope", { content: "x" }), { status: 400, code: "invalid_request" });
});

/* -------------------------------------------------------------- renderStream */

test("renderStream: openai-chat emits 2 chunks plus [DONE]", () => {
  const sse = renderStream("openai-chat", { id: "chatcmpl_s", model: "doubao-ai-translation", content: "hi" });
  const blocks = frames(sse);
  assert.equal(blocks.length, 3);
  assert.equal(blocks[0].data.choices[0].delta.content, "hi");
  assert.equal(blocks[1].data.choices[0].finish_reason, "stop");
  assert.equal(blocks[2].data, "[DONE]");
});

test("renderStream: openai-chat adds a usage chunk when includeUsage is set", () => {
  const sse = renderStream("openai-chat", { id: "c", model: "m", content: "hi", includeUsage: true });
  const blocks = frames(sse);
  assert.equal(blocks.length, 4);
  assert.deepEqual(blocks[2].data.choices, []);
  assert.deepEqual(blocks[2].data.usage, { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 });
});

test("renderStream: every frame is a well-formed SSE block with a trailing blank line", () => {
  const sse = renderStream("openai-chat", { id: "x", model: "m", content: "hi", includeUsage: true });
  assert.ok(sse.endsWith("\n\n"));
  for (const block of sse.split("\n\n").filter(Boolean)) {
    assert.match(block, /^data: .+$/);
  }
});

test("renderStream rejects unknown protocols", () => {
  assertServiceError(() => renderStream("nope", { content: "x" }), { status: 400, code: "invalid_request" });
});

/* ------------------------------------------------------------ consistency */

test("adapt then render both shapes consistently", () => {
  const request = adaptRequest("openai-chat", {
    model: "volcengine-translate",
    messages: [{ role: "user", content: "source" }],
  });
  const json = renderResponse(request.protocol, { model: request.model, content: "translated" });
  const sse = renderStream(request.protocol, { model: request.model, content: "translated" });
  assert.equal(json.model, request.model);
  assert.equal(json.choices[0].message.content, "translated");
  assert.equal(frames(sse)[0].data.choices[0].delta.content, "translated");
});
