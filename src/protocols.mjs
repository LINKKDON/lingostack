// Protocol adaptation for the one HTTP shape this package speaks: OpenAI Chat
// Completions (`POST /v1/chat/completions`). magpie, Read Frog, Cherry Studio
// and the Worker all use it; the Responses and Anthropic layers were removed
// because no host called them.
//
// This module only *collects* what the caller needs: the plain-text user
// message, the system/developer context, the raw target language, stream
// flags and the scene. It never parses or normalizes a language — that is
// lang.mjs' job — and it never talks to the network.

import { invalid } from "./errors.mjs";

/** The only canonical pathname this service answers. */
export const CHAT_PATH = "/v1/chat/completions";
const PROTOCOL = "openai-chat";

/** Canonical pathname -> protocol name. Kept for `protocolOf`. */
export const PROTOCOLS = Object.freeze({ [CHAT_PATH]: PROTOCOL });

const CONTEXT_MODES = new Set(["default", "subtitle", "subtitle-context"]);

// Body fields that only make sense for a full chat/tool backend. A pure
// translation proxy cannot honour any of them, so they are rejected loudly
// instead of being silently dropped.
const UNSUPPORTED_FIELDS = [
  "tools",
  "functions",
  "function_call",
  "conversation",
  "reasoning",
  "reasoning_effort",
  "background",
  "audio",
  "prediction",
  "prompt",
];

const CHAT_ROLES = new Set(["system", "developer", "user", "assistant"]);

// Per-message fields that imply a tool/audio exchange.
const MESSAGE_UNSUPPORTED = ["tool_calls", "function_call", "audio", "tool_call_id", "image_url"];

const UNSUPPORTED_MESSAGE = "Requested capability is not supported by this translation service.";
const PLAIN_TEXT_REQUIRED = "A plain-text user message is required.";

/* ------------------------------------------------------------------ paths */

/**
 * Map a request pathname to the protocol name, or null. Tolerates a query
 * string, a fragment and trailing slashes.
 */
export function protocolOf(pathname) {
  if (typeof pathname !== "string") return null;
  let path = pathname.trim();
  if (path === "") return null;
  const cut = path.search(/[?#]/);
  if (cut >= 0) path = path.slice(0, cut);
  path = path.replace(/\/+$/, "");
  if (!path.startsWith("/")) path = `/${path}`;
  return Object.hasOwn(PROTOCOLS, path) ? PROTOCOLS[path] : null;
}

/* ---------------------------------------------------------------- helpers */

/** False for null/undefined/false/""/[]/{} — the same rule the original plugin used. */
function hasValue(value) {
  if (value == null || value === false || value === "") return false;
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === "object") return Object.keys(value).length > 0;
  return true;
}

function unsupported(param) {
  throw invalid(UNSUPPORTED_MESSAGE, "unsupported_feature", param);
}

/** Read one header from a `Headers` instance or a plain object, case-insensitively. */
function headerValue(headers, name) {
  if (!headers) return undefined;
  if (typeof headers.get === "function") {
    const value = headers.get(name);
    return value == null ? undefined : String(value);
  }
  const wanted = name.toLowerCase();
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() !== wanted) continue;
    const value = headers[key];
    if (Array.isArray(value)) return value.length > 0 && value[0] != null ? String(value[0]) : undefined;
    return value == null ? undefined : String(value);
  }
  return undefined;
}

function requireBody(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw invalid("Invalid request parameters.", "invalid_request", "body");
  }
  return body;
}

/**
 * Flatten a `content` value to text. Strings pass through; arrays must contain
 * only `{ type: "text", text }` parts (everything else is unsupported input).
 */
function textContent(value, { nullable = false, field = "content" } = {}) {
  if (value == null) {
    if (nullable) return "";
    throw invalid(PLAIN_TEXT_REQUIRED, "unsupported_input", field);
  }
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) {
    throw invalid("Only plain-text message content is supported.", "unsupported_input", field);
  }
  let text = "";
  for (const part of value) {
    if (!part || typeof part !== "object" || Array.isArray(part) || part.type !== "text") {
      throw invalid("Only plain-text message content is supported.", "unsupported_input", field);
    }
    if (typeof part.text !== "string") {
      throw invalid("Text content must be a string.", "invalid_request", field);
    }
    text += part.text;
  }
  return text;
}

/**
 * Walk a chat `messages` list, collecting system/developer context and the text
 * of the *last* user message. Anything that is not plain text is rejected.
 */
function readMessages(value, { contexts, field = "messages" }) {
  if (!Array.isArray(value) || value.length === 0) {
    throw invalid("A nonempty message list is required.", "invalid_request", field);
  }
  let user;
  for (const message of value) {
    if (!message || typeof message !== "object" || Array.isArray(message)) {
      throw invalid("Only plain-text messages are supported.", "unsupported_input", field);
    }
    if (typeof message.role !== "string" || !CHAT_ROLES.has(message.role)) {
      throw invalid("Only plain-text messages are supported.", "unsupported_input", field);
    }
    for (const key of MESSAGE_UNSUPPORTED) {
      if (hasValue(message[key])) unsupported(key);
    }
    const text = textContent(message.content, {
      nullable: message.role === "assistant",
      field: "content",
    });
    if (message.role === "system" || message.role === "developer") contexts.push(text);
    else if (message.role === "user") user = text;
  }
  if (typeof user !== "string" || user.trim() === "") {
    throw invalid(PLAIN_TEXT_REQUIRED, "unsupported_input");
  }
  return user;
}

function sceneOf(raw, param) {
  if (raw == null || raw === "") return null;
  const numeric =
    typeof raw === "number" ? raw : typeof raw === "string" && /^[1-6]$/.test(raw.trim()) ? Number(raw.trim()) : NaN;
  if (!Number.isInteger(numeric) || numeric < 1 || numeric > 6) {
    throw invalid("doubao_scene must be an integer between 1 and 6.", "invalid_request", param);
  }
  return numeric;
}

/* ------------------------------------------------------- capability check */

/**
 * Reject everything a translation service cannot honour. Throws a 400
 * `unsupported_feature` naming the offending field.
 */
export function checkCapabilities(body) {
  const value = requireBody(body);
  for (const key of UNSUPPORTED_FIELDS) {
    if (hasValue(value[key])) unsupported(key);
  }
  if (hasValue(value.tool_choice) && value.tool_choice !== "none") unsupported("tool_choice");
  if (hasValue(value.thinking) && value.thinking.type !== "disabled") unsupported("thinking");
  if (value.n != null && value.n !== 1) unsupported("n");
  if (
    hasValue(value.modalities) &&
    (!Array.isArray(value.modalities) || value.modalities.some((entry) => entry !== "text"))
  ) {
    unsupported("modalities");
  }
  // `response_format: { type: "text" }` is a no-op for us and stays allowed;
  // anything structured (json_object / json_schema) is not.
  if (hasValue(value.response_format) && value.response_format.type !== "text") unsupported("response_format");
  // Tool/audio payloads can also ride on individual messages (assistant
  // `tool_calls`, a `tool` role turn, an inline image part). Reject them here
  // too so the check is complete without walking the request.
  if (Array.isArray(value.messages)) {
    for (const message of value.messages) {
      if (!message || typeof message !== "object") continue;
      for (const key of MESSAGE_UNSUPPORTED) {
        if (hasValue(message[key])) unsupported(key);
      }
    }
  }
}

/* ------------------------------------------------------- request adaptation */

/**
 * Adapt one chat request body into the translation kernel's canonical view.
 *
 * Returns `{ protocol, model, stream, includeUsage, target, text, contextMode,
 * scene }` plus the additive `contexts` field the language resolver reads.
 * `target` is the *raw* value: parsing it is lang.mjs' job.
 */
export function adaptRequest(protocol, body, { headers, options } = {}) {
  if (protocol !== PROTOCOL) {
    throw invalid("Unsupported protocol.", "invalid_request", "protocol");
  }
  const value = requireBody(body);
  checkCapabilities(value);

  const contexts = [];
  const text = readMessages(value.messages, { contexts });

  let target = value.target_lang;
  if (target == null || target === "") target = headerValue(headers, "x-doubao-target-lang");
  if (target != null && target !== "" && typeof target !== "string") {
    throw invalid("target_lang must be a string.", "invalid_request", "target_lang");
  }
  const rawTarget = target == null || target === "" ? null : target;

  const headerMode = headerValue(headers, "x-doubao-context-mode");
  const contextMode = headerMode == null || headerMode === "" ? "default" : headerMode.trim().toLowerCase();
  if (!CONTEXT_MODES.has(contextMode)) {
    throw invalid("x-doubao-context-mode must be default, subtitle, or subtitle-context.", "invalid_request");
  }

  const optionScene =
    Number.isInteger(options?.scene) && options.scene >= 1 && options.scene <= 6 ? options.scene : null;
  const scene =
    sceneOf(value.doubao_scene, "doubao_scene") ??
    sceneOf(headerValue(headers, "x-doubao-scene"), "x-doubao-scene") ??
    optionScene;

  let model = null;
  if (value.model != null && value.model !== "") {
    if (typeof value.model !== "string") throw invalid("model must be a string.", "invalid_request", "model");
    model = value.model;
  }

  return {
    protocol,
    model,
    stream: value.stream === true,
    includeUsage: value.stream_options?.include_usage === true,
    target: rawTarget,
    text,
    contextMode,
    scene,
    // Additive, not part of the frozen eight-key shape: the language resolver
    // reads system/developer context from here.
    contexts,
    instructions: null,
  };
}

/* ---------------------------------------------------------------- output */

function newId(prefix) {
  const uuid = globalThis.crypto?.randomUUID?.();
  const raw = uuid
    ? uuid.replaceAll("-", "")
    : `${Date.now().toString(16)}${Math.random().toString(16).slice(2)}`;
  return `${prefix}_${raw}`;
}

function stringOf(value) {
  return typeof value === "string" ? value : value == null ? "" : String(value);
}

function usageOf(usage) {
  const base = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
  if (!usage || typeof usage !== "object" || Array.isArray(usage)) return base;
  const merged = { ...base };
  for (const [key, entry] of Object.entries(usage)) {
    if (entry === undefined || entry === null) continue;
    if (Object.hasOwn(merged, key)) merged[key] = entry;
  }
  return merged;
}

/**
 * The complete (non-streaming) JSON body: an OpenAI chat completion.
 * `{ id, model, content, usage }` — `id` and `usage` are optional.
 */
export function renderResponse(protocol, { id, model, content, usage, created } = {}) {
  if (protocol !== PROTOCOL) {
    throw invalid("Unsupported protocol.", "invalid_request", "protocol");
  }
  const created_at = Number.isFinite(created) ? Math.floor(created) : Math.floor(Date.now() / 1000);
  return {
    id: id ?? newId("chatcmpl"),
    object: "chat.completion",
    created: created_at,
    model: model == null ? null : stringOf(model),
    choices: [{ index: 0, message: { role: "assistant", content: stringOf(content) }, finish_reason: "stop" }],
    usage: usageOf(usage),
  };
}

/**
 * The complete SSE body (a string, not a ReadableStream). The caller wraps it
 * in `new Response(...)` with `text/event-stream`.
 */
export function renderStream(protocol, { id, model, content, includeUsage, usage, created } = {}) {
  if (protocol !== PROTOCOL) {
    throw invalid("Unsupported protocol.", "invalid_request", "protocol");
  }
  const complete = renderResponse(protocol, { id, model, content, usage, created });
  const frames = [];
  const emit = (value) => frames.push(`data: ${JSON.stringify(value)}\n\n`);
  const chunk = (delta, finish) => ({
    id: complete.id,
    object: "chat.completion.chunk",
    created: complete.created,
    model: complete.model,
    choices: [{ index: 0, delta, finish_reason: finish }],
  });
  emit(chunk({ role: "assistant", content: complete.choices[0].message.content }, null));
  emit(chunk({}, "stop"));
  if (includeUsage === true) {
    emit({
      id: complete.id,
      object: "chat.completion.chunk",
      created: complete.created,
      model: complete.model,
      choices: [],
      usage: complete.usage,
    });
  }
  frames.push("data: [DONE]\n\n");
  return frames.join("");
}
