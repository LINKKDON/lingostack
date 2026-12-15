// The Hy (腾讯混元翻译) upstream: an anonymous device login plus a streaming
// translation call. Kept free of magpie and of the plugin's own protocol
// rendering so it can be unit-tested with a fake `fetch`.
//
// Protocol reference: magpie-hy-translate (MIT, Copyright (c) 2026 cdredfox).

import { ServiceError, invalid, tooLarge, upstreamError } from "../errors.mjs";
import { LIMITS } from "../limits.mjs";
import { readBoundedText, waitWithSignal } from "../plugin-kit.mjs";
import { parseRetryAfter } from "../throttle.mjs";

const responseOverflow = () => upstreamError("Hy response is too large.", "upstream_stream_error", 502);
const readResponse = async (response, signal) => {
  try {
    return await readBoundedText(response, { limit: LIMITS.upstreamResponseBytes, signal, overflow: responseOverflow });
  } catch (error) {
    if (signal?.aborted || error?.name === "AbortError" || error?.name === "TimeoutError" || error instanceof ServiceError) throw error;
    throw upstreamError(`Hy 响应读取失败：${error?.message ?? String(error)}`, "upstream_network_error", 502);
  }
};
const discard = (response) => {
  try { void response.body?.cancel().catch(() => {}); } catch { /* already closed */ }
};

const HY_BASE = "https://translate.hunyuan.tencent.com";
const LOGIN_PATH = "/api/login/anon";
const TRANSLATE_PATH = "/api/v1/translate";
const X_SOURCE = "pc_plugin";

/** The upstream refuses anything else; every request pins this scene. */
const HY_SCENE = "web_auto";

/** Per-request text ceiling the endpoint itself documents. */
export const HY_MAX_CHARS = LIMITS.hyUnitChars;

/** Renew a token a minute early so a slow batch never races the expiry. */
const TOKEN_LEAD_MS = 60_000;

const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

/** A 401 that tells magpie to flag the account (same shape as the Doubao path). */
function signInExpired(message = "Hy 匿名登录已失效，请重新登录。") {
  return Object.assign(new ServiceError("sign_in_expired", 401, message), {
    signIn: "expired",
  });
}

/**
 * An anonymous identity: one `deviceId`, one token, refreshed on demand.
 * `authorize` is single-flight, so ten concurrent batches share one login.
 */
export function createHyAuth({ deviceId, fetchImpl = globalThis.fetch, loginTimeoutMs = LIMITS.hyLoginTimeoutMs } = {}) {
  const id = String(deviceId ?? "").trim();
  if (!id) throw new ServiceError("device_id_missing", 401, "Hy 匿名身份缺失，请重新登录。");
  let current = null;
  let inflight = null;

  const valid = (auth, now = Date.now()) =>
    Boolean(auth?.token) && (auth.expiresAt === undefined || now < auth.expiresAt - TOKEN_LEAD_MS);

  const login = async ({ signal } = {}) => {
    const res = await fetchImpl(HY_BASE + LOGIN_PATH, {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
        "x-source": X_SOURCE,
        "user-agent": UA,
      },
      body: JSON.stringify({ deviceId: id }),
      signal,
    });
    if (signal?.aborted) {
      discard(res);
      signal.throwIfAborted();
    }
    if (!res.ok) {
      discard(res);
      throw upstreamError(`Hy 匿名登录失败 (HTTP ${res.status})`, "sign_in_failed", 502);
    }
    const raw = await readResponse(res, signal);
    let data = null;
    try { data = JSON.parse(raw); } catch { /* checked below */ }
    const userId = data?.userId ?? data?.user_id;
    const token = data?.token;
    if (typeof userId !== "string" || !userId || typeof token !== "string" || !token) {
      throw upstreamError("Hy 匿名登录返回了意外的格式", "sign_in_failed", 502);
    }
    signal?.throwIfAborted();
    const maxAge = Number(data?.maxAge ?? data?.max_age ?? 0);
    current = {
      userId,
      token,
      // `maxAge` is in seconds, not milliseconds.
      expiresAt: Number.isFinite(maxAge) && maxAge > 0 ? Date.now() + maxAge * 1000 : undefined,
    };
    return current;
  };

  const sharedLogin = () => {
    if (!inflight) {
      // Never bind this shared operation to a translation request's signal.
      // A finite independent deadline still clears an abandoned login.
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(new DOMException("Hy login timed out.", "TimeoutError")), loginTimeoutMs);
      inflight = waitWithSignal(login({ signal: controller.signal }), controller.signal)
        .finally(() => { clearTimeout(timer); inflight = null; });
    }
    return inflight;
  };
  return {
    deviceId: id,
    async authorize({ signal } = {}) {
      signal?.throwIfAborted();
      if (valid(current)) return current;
      return waitWithSignal(sharedLogin(), signal);
    },
    async reauthorize({ signal } = {}) {
      signal?.throwIfAborted();
      current = null;
      return waitWithSignal(sharedLogin(), signal);
    },
  };
}

/** SSE accumulator: one per translation request. */
export function createSseState() {
  return { buffer: "", text: "", detected: null, error: null, blocked: false, done: false };
}

/**
 * Feed one chunk of an `text/event-stream` body into `state`. Frames are
 * separated by a blank line; `data:` lines carry one JSON payload each.
 */
export function feedSse(state, chunk) {
  if (state.done || state.error || state.blocked) return state;
  state.buffer += chunk;
  const frames = state.buffer.split(/\r?\n\r?\n/);
  state.buffer = frames.pop() ?? "";
  for (const frame of frames) {
    const lines = [];
    for (const line of frame.split(/\r?\n/)) {
      if (line.startsWith("data:")) lines.push(line.slice(5).replace(/^ /, ""));
    }
    if (lines.length === 0) continue;
    const data = lines.join("\n").trim();
    if (data === "[DONE]") {
      state.done = true;
      break;
    }
    let payload;
    try {
      payload = JSON.parse(data);
    } catch {
      continue;
    }
    if (payload && typeof payload === "object" && payload.error) {
      state.error = String(payload.error.message ?? "upstream reported an error");
      break;
    }
    const delta = payload?.choices?.[0]?.delta?.content;
    if (typeof delta === "string" && delta) state.text += delta;
    const detected = payload?.detected_language;
    if (typeof detected === "string") state.detected ??= detected;
    else if (detected && typeof detected.code === "string") state.detected ??= detected.code;
    const finish = payload?.choices?.[0]?.finish_reason;
    if (finish === "stop") state.done = true;
    else if (finish === "content_filter") state.blocked = true;
    else if (finish === "error") state.error ??= "upstream finish_reason=error";
    if (state.done || state.error || state.blocked) break;
  }
  // Terminal frames close the logical stream, including any trailing partial
  // frame from the same transport chunk. Later feeds must be no-ops.
  if (state.done || state.error || state.blocked) state.buffer = "";
  return state;
}

/** The JSON fallback some upstream builds return instead of SSE. */
function readJsonBody(payload) {
  const text = payload?.translated_text ?? payload?.translation;
  if (typeof text !== "string") return null;
  const detected = payload?.detected_language;
  return {
    text,
    detected: typeof detected === "string" ? detected : (detected?.code ?? null),
  };
}

// `Retry-After` parsing is shared with the Doubao path and lives in the generic throttle.
export { parseRetryAfter };

function upstreamMessage(status, detail) {
  let message = detail.slice(0, 300);
  try {
    const payload = JSON.parse(detail);
    message = payload?.error?.message || payload?.message || message;
  } catch {
    /* keep the raw text */
  }
  return `Hy 翻译接口返回错误 (HTTP ${status})${message ? `: ${message}` : ""}`;
}

/**
 * Translate one unit. `targetLang` must already be a Hy code.
 * Returns `{ text, detected }`; throws `ServiceError` on every failure path.
 */
export async function translateSegment({
  text,
  targetLang,
  auth,
  signal,
  fetchImpl = globalThis.fetch,
}) {
  signal?.throwIfAborted();
  const source = String(text ?? "").trim();
  if (!source) return { text: "", detected: null };
  if (source.length > HY_MAX_CHARS) {
    throw tooLarge(`单个翻译单元超过 ${HY_MAX_CHARS} 字符，请按段落拆分后再试。`);
  }

  const call = (credentials) =>
    fetchImpl(HY_BASE + TRANSLATE_PATH, {
      method: "POST",
      headers: {
        accept: "text/event-stream",
        "cache-control": "no-cache",
        "content-type": "application/json",
        "user-agent": UA,
        "x-source": X_SOURCE,
        "x-id": credentials.userId,
        "x-token": credentials.token,
      },
      body: JSON.stringify({
        source_text: source,
        source_language: "auto",
        target_language: targetLang,
        scene: HY_SCENE,
      }),
      signal,
    });

  const send = async (credentials) => {
    try {
      return await call(credentials);
    } catch (error) {
      // An abort belongs to the caller (499/504); anything else is a transport
      // failure and must not surface as a 500 internal error.
      if (signal?.aborted || error?.name === "AbortError" || error?.name === "TimeoutError" || error instanceof ServiceError) throw error;
      throw upstreamError(
        `Hy 请求失败：${error?.message ?? String(error)}`,
        "upstream_network_error",
        502,
      );
    }
  };

  const login = async (attempt) => {
    try {
      return await attempt({ signal });
    } catch (error) {
      if (signal?.aborted || error?.name === "AbortError" || error?.name === "TimeoutError" || error instanceof ServiceError) throw error;
      throw upstreamError(
        `Hy 登录失败：${error?.message ?? String(error)}`,
        "sign_in_failed",
        502,
      );
    }
  };

  // A transport failure or a 5xx is retried once, as the Doubao path does;
  // 401/403 re-login below has its own single retry, and 429 is not retried
  // here: the process-wide throttle (./throttle.mjs) paces and retries it.
  let credentials = await login(auth.authorize);
  let retries = 0;
  let refreshed = false;
  let res;
  for (;;) {
    signal?.throwIfAborted();
    try {
      res = await send(credentials);
    } catch (error) {
      const retriable = error instanceof ServiceError && error.code === "upstream_network_error";
      if (!retriable || signal?.aborted || retries >= 1) throw error;
      retries += 1;
      continue;
    }
    if ((res.status === 401 || res.status === 403) && !refreshed) {
      discard(res);
      refreshed = true;
      credentials = await login(auth.reauthorize);
      continue;
    }
    if (res.status >= 500 && retries < 1) {
      discard(res);
      retries += 1;
      continue;
    }
    break;
  }
  if (res.status === 401 || res.status === 403) {
    discard(res);
    throw signInExpired();
  }
  if (!res.ok) {
    const detail = await readResponse(res, signal);
    const message = upstreamMessage(res.status, detail);
    if (res.status === 429) {
      // The throttle (`./throttle.mjs`) owns retrying; hand it the upstream's own
      // pacing hint when there is one.
      const limited = upstreamError(message, "upstream_rate_limited", 429);
      const waitMs = parseRetryAfter(res.headers?.get?.("retry-after"));
      if (waitMs !== null) limited.retryAfterMs = waitMs;
      throw limited;
    }
    if (res.status === 400) throw invalid(message, "upstream_rejected");
    throw upstreamError(message, "upstream_http_error", 502);
  }

  const type = res.headers.get("content-type") ?? "";
  if (type.includes("application/json")) {
    const raw = await readResponse(res, signal);
    let payload = null;
    try { payload = JSON.parse(raw); } catch { /* checked below */ }
    const parsed = readJsonBody(payload);
    if (!parsed) throw upstreamError("Hy 返回了无法解析的响应。", "upstream_bad_response", 502);
    if (!parsed.text) throw upstreamError("Hy 返回了空译文。", "empty_translation", 502);
    return parsed;
  }

  const state = createSseState();
  const reader = res.body?.getReader?.();
  if (!reader) throw upstreamError("Hy 返回了空的响应体。", "upstream_bad_response", 502);
  const decoder = new TextDecoder();
  let bytes = 0;
  let finished = false;
  try {
    for (;;) {
      signal?.throwIfAborted();
      const { done, value } = await waitWithSignal(reader.read(), signal);
      if (done) { finished = true; break; }
      bytes += value.byteLength;
      if (bytes > LIMITS.upstreamResponseBytes) throw responseOverflow();
      feedSse(state, decoder.decode(value, { stream: true }));
      if (state.done || state.error || state.blocked) break;
    }
    feedSse(state, decoder.decode());
    // The last frame may arrive without its blank-line terminator.
    if (state.buffer.trim()) feedSse(state, "\n\n");
  } catch (error) {
    if (signal?.aborted || error?.name === "AbortError" || error?.name === "TimeoutError" || error instanceof ServiceError) throw error;
    throw upstreamError(`Hy 响应读取失败：${error?.message ?? String(error)}`, "upstream_network_error", 502);
  } finally {
    if (!finished) {
      try { void reader.cancel().catch(() => {}); } catch { /* already closed */ }
    }
    reader.releaseLock();
  }

  if (state.blocked) throw invalid("Hy 拒绝翻译该内容（内容过滤）。", "content_filtered");
  if (state.error) throw upstreamError(`Hy 翻译失败：${state.error}`, "upstream_error", 502);
  if (!state.text) throw upstreamError("Hy 返回了空译文。", "empty_translation", 502);
  return { text: state.text, detected: state.detected };
}
