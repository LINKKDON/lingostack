// The skeleton both providers of this package share.
//
// Doubao and Hy differ in credential and upstream, not in plumbing: option
// parsing, the loader's request gate, the failure responder, the cached auth
// client and the abort helpers were duplicated verbatim. Keeping one copy is
// what stops the two providers from drifting apart on edge cases (a bad
// option, a 401, an oversized body) that no test can tell apart by design.

import { abortError, errorPayload, invalid, ServiceError, tooLarge } from "./errors.mjs";
import { adaptRequest, protocolOf } from "./protocols.mjs";

/** A string or number inside `[min, max]`, else the fallback. Never throws. */
export function pickInt(value, fallback, { min, max }) {
  const number = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  if (typeof number !== "number" || !Number.isInteger(number)) return fallback;
  if (number < min || number > max) return fallback;
  return number;
}

/** A non-empty trimmed string, else the fallback. Used for `targetLang`. */
export function pickString(value, fallback) {
  return typeof value === "string" && value.trim() ? value.trim() : fallback;
}

export function timeoutSignal(ms) {
  return typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(ms) : undefined;
}

export function combineSignals(...signals) {
  const usable = signals.filter(Boolean);
  if (usable.length === 0) return undefined;
  if (usable.length === 1) return usable[0];
  if (typeof AbortSignal.any === "function") return AbortSignal.any(usable);
  return usable[0];
}

/**
 * Build a `failure(error)` responder: maps any thrown value to an OpenAI-shaped
 * response and flips expired credentials to a 401 with `X-Magpie-Sign-In`.
 */
export function makeFailure({ expiredCodes = new Set(), fallbackMessage }) {
  return function failure(error) {
    const value = error instanceof ServiceError ? error : null;
    const payload = errorPayload(error, fallbackMessage);
    const expired = value ? expiredCodes.has(value.code) : false;
    const status = expired ? 401 : payload.status;
    const headers = { ...payload.headers };
    if (expired) headers["X-Magpie-Sign-In"] = "expired";
    return Response.json(payload.body, { status, headers });
  };
}

/**
 * One auth client per saved credential, so a token survives across requests.
 * Bounded: the oldest entry is dropped past `limit`, matching the old Maps.
 */
export function createClientCache(limit = 16) {
  const cache = new Map();
  return {
    get(key, create) {
      const hit = cache.get(key);
      if (hit) return hit;
      const value = create();
      if (cache.size >= limit) cache.delete(cache.keys().next().value);
      cache.set(key, value);
      return value;
    },
    set(key, value) {
      if (cache.size >= limit) cache.delete(cache.keys().next().value);
      cache.set(key, value);
      return value;
    },
    get size() {
      return cache.size;
    },
  };
}

/** Wait for shared work without allowing one caller to cancel other waiters. */
export function waitWithSignal(promise, signal) {
  if (!signal) return promise;
  return new Promise((resolve, reject) => {
    let settled = false;
    const settle = (callback, value) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", aborted);
      callback(value);
    };
    const aborted = () => settle(reject, signal.reason ?? new DOMException("Aborted", "AbortError"));
    // Attach both handlers even when already aborted: the supplied work may
    // reject later and must never become an unhandled rejection.
    Promise.resolve(promise).then((value) => settle(resolve, value), (error) => settle(reject, error));
    if (signal.aborted) aborted();
    else signal.addEventListener("abort", aborted, { once: true });
  });
}

/** Bound allocation by raw bytes; cancel unfinished reads and always release. */
export async function readBoundedText(source, { limit, signal, overflow }) {
  signal?.throwIfAborted();
  const reader = source.body?.getReader?.();
  if (!reader) {
    const text = typeof source.text === "function" ? await waitWithSignal(source.text(), signal) : "";
    if (new TextEncoder().encode(text).byteLength > limit) throw overflow();
    return text;
  }
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = "";
  let finished = false;
  try {
    for (;;) {
      signal?.throwIfAborted();
      const { done, value } = await waitWithSignal(reader.read(), signal);
      if (done) {
        finished = true;
        return text + decoder.decode();
      }
      bytes += value.byteLength;
      if (bytes > limit) throw overflow();
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    if (!finished) {
      try { void reader.cancel().catch(() => {}); } catch { /* already closed */ }
    }
    reader.releaseLock();
  }
}

/**
 * The loader gate both providers run before any upstream work: same-origin POST
 * to a known protocol path, JSON object body under the byte ceiling, adapted to
 * the kernel's canonical request. Throws a `ServiceError` for every rejection.
 */
export async function readAdaptedRequest(request, { baseURL, maxBodyBytes, options }) {
  const requestUrl = new URL(request.url);
  const protocol = protocolOf(requestUrl.pathname);
  request.signal.throwIfAborted();
  if (requestUrl.origin !== new URL(baseURL).origin || request.method !== "POST" || !protocol) {
    throw invalid("Unsupported translation endpoint.");
  }
  const raw = await readBoundedText(request, {
    limit: maxBodyBytes,
    signal: request.signal,
    overflow: () => tooLarge("Translation request is too large."),
  });
  let body;
  try {
    body = JSON.parse(raw);
  } catch {
    throw invalid("Invalid request JSON.");
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw invalid("Invalid request body.");
  }
  return { protocol, adapted: adaptRequest(protocol, body, { headers: request.headers, options }) };
}

/** Re-export so both providers resolve abort/timeout errors the same way. */
export { abortError };
