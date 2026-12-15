// Second provider of this package: 腾讯 Hy 翻译 (Hunyuan translate), anonymous.
//
// The host loads every function a plugin module exports, so `HyTranslatePlugin`
// next to `default` registers a second provider without touching the Doubao
// one. The kernel (protocols / units / lang) is shared; only the upstream and
// its credential differ.
//
// Protocol reference: magpie-hy-translate (MIT, Copyright (c) 2026 cdredfox).

import { abortError, invalid, ServiceError, tooLarge, upstreamError } from "../errors.mjs";
import { LIMITS } from "../limits.mjs";
import {
  combineSignals,
  createClientCache,
  makeFailure,
  pickInt,
  pickString,
  readAdaptedRequest,
  timeoutSignal,
} from "../plugin-kit.mjs";
import { renderResponse, renderStream } from "../protocols.mjs";
import { collectTexts, planBatches, rebuild, splitUnits } from "../units.mjs";
import { LANGUAGE_PATTERN, normalizeLanguage, stripInstruction } from "../lang.mjs";
import { HY_MAX_CHARS, createHyAuth, translateSegment } from "./upstream.mjs";
import { sharedMemo } from "./memo.mjs";
import { sharedThrottle } from "./throttle.mjs";
import { hyLanguageList, toHyLang } from "./langs.mjs";

// `crypto.randomUUID` is a global in Node 19+, Bun and Workers; importing
// `node:crypto` would keep this module out of the Worker bundle.
const newId = () => globalThis.crypto.randomUUID();

export const HY_PROVIDER = "txhy-translate";
/** A local origin the gateway can call; the real host only appears in `fetch`. */
export const HY_BASE_URL = "https://txhy-translate.invalid/v1";
const PLACEHOLDER_KEY = "hy-anon";
const MAX_BODY_BYTES = LIMITS.pluginBodyBytes;
const MAX_BATCHES = LIMITS.batches;
const EXPIRED_CODES = new Set(["sign_in_expired", "device_id_missing"]);

const MODEL_ID = "hy-translation";
// `hy` was the id before the rename; hosts that cached the old list still send it.
const MODEL_ALIASES = new Set([MODEL_ID, "hy"]);

/** Mirror `resolveEngine`: a missing id means the default, anything else must match. */
function requireModel(model) {
  const raw = typeof model === "string" ? model.trim() : "";
  if (raw === "") return MODEL_ID;
  // Hosts hand a model id over as it was listed, sometimes decorated with a
  // provider prefix, a slot suffix or a "provider:model" join. Accept the id
  // whenever one of its segments is the model itself.
  const segments = raw.toLowerCase().split(/[\/:@#\s]+/).filter(Boolean);
  if (!segments.some((part) => MODEL_ALIASES.has(part))) {
    throw new ServiceError(
      "model_not_found",
      404,
      `Unsupported model. Use one of: ${MODEL_ID}. (received ${JSON.stringify(raw)})`,
      { param: "model" },
    );
  }
  return MODEL_ID;
}

const DEFAULTS = {
  // Hy has no batch endpoint, so this is the only speed lever. Its default is
  // its own number (LIMITS.hyDefaultConcurrency), not the Doubao one.
  maxConcurrency: LIMITS.hyDefaultConcurrency,
  requestTimeoutMs: 60000,
  totalTimeoutMs: 300000,
  targetLang: "zh",
};

function parseOptions(raw) {
  const value = raw && typeof raw === "object" ? raw : {};
  // magpie hands the *same* package-level options object to every provider
  // function of a package, and only boolean switches are per provider. Hy
  // therefore reads namespaced keys (`hyMaxConcurrency`, …) and falls back to
  // its own defaults, never to the Doubao values under the same plain names.
  return {
    maxConcurrency: pickInt(value.hyMaxConcurrency, DEFAULTS.maxConcurrency, {
      min: 1,
      max: LIMITS.hyMaxConcurrency,
    }),
    requestTimeoutMs: pickInt(value.hyRequestTimeoutMs, DEFAULTS.requestTimeoutMs, {
      min: 1000,
      max: 600000,
    }),
    totalTimeoutMs: pickInt(value.hyTotalTimeoutMs, DEFAULTS.totalTimeoutMs, {
      min: 1000,
      max: 3600000,
    }),
    // `targetLang` is the one plain name Hy still honours: both providers
    // default to Chinese, so sharing it is harmless, and users expect the
    // obvious key to work. Numbers stay namespaced.
    targetLang: pickString(value.hyTargetLang ?? value.targetLang, DEFAULTS.targetLang),
  };
}

/** Echo the id the client sent: hosts that compare request and response models
 * would otherwise flag the alias ("hy") as a silent model switch. */
function echoModel(model) {
  const raw = typeof model === "string" ? model.trim() : "";
  return raw === "" ? MODEL_ID : raw;
}

function models() {
  return {
    "hy-translation": {
      name: "腾讯 Hy 翻译",
      // The endpoint takes at most 10,000 characters per request.
      limit: { context: HY_MAX_CHARS, output: HY_MAX_CHARS },
      tool_call: false,
      reasoning: false,
      modalities: { input: ["text"], output: ["text"] },
    },
  };
}

/** Resolve a language value, preserving Hy's Cantonese before shared folding. */
function hyLanguageHint(value) {
  if (typeof value !== "string") return null;
  const text = value.trim().replace(/[\s:：,，.。;；!！?？]+$/, "");
  if (/^(?:cantonese|粤语|粵語)$/i.test(text)) return "yue";
  return toHyLang(text.replace(/_/g, "-")) ?? toHyLang(normalizeLanguage(text));
}

function languageFromHyInstruction(value) {
  if (typeof value !== "string") return null;
  // Only the target capture is a language value. Scanning the entire sentence
  // would mistake "from Cantonese into English" for a Cantonese target.
  const guess = value.match(LANGUAGE_PATTERN)?.[1];
  return guess === undefined ? null : hyLanguageHint(guess);
}

function resolveHyTarget({ explicit, instruction, contexts, fallback }) {
  const asked = String(explicit ?? "").trim();
  // Unknown explicit values return null so the caller reports the 38 codes.
  if (asked) return hyLanguageHint(asked);
  const fromInstruction = languageFromHyInstruction(instruction);
  if (fromInstruction) return fromInstruction;
  const found = new Set();
  for (const entry of Array.isArray(contexts) ? contexts : []) {
    const text = typeof entry === "string" ? entry : entry?.text;
    const language = languageFromHyInstruction(text);
    if (language) found.add(language);
  }
  if (found.size > 1) throw invalid("Conflicting target languages.", "invalid_request");
  return found.values().next().value ?? hyLanguageHint(fallback);
}

/** Keep a unit's own leading/trailing whitespace: upstream trims its input. */
function splitPadding(unit) {
  const lead = /^\s*/.exec(unit)[0];
  const trail = /\s*$/.exec(unit.slice(lead.length))[0];
  return { lead, core: unit.slice(lead.length, unit.length - trail.length), trail };
}

const failure = makeFailure({
  expiredCodes: EXPIRED_CODES,
  fallbackMessage: "Hy translation failed.",
});

/** One auth client per saved identity, so a token survives across requests. */
const CLIENTS = createClientCache(16);
const clientFor = (deviceId) => CLIENTS.get(deviceId, () => createHyAuth({ deviceId }));

function credentialOf(auth) {
  const key = auth && auth.type === "api" && typeof auth.key === "string" ? auth.key.trim() : "";
  if (!key) {
    throw Object.assign(
      new ServiceError("sign_in_missing", 401, "请先完成 Hy 匿名登录（无需账号，点一次即可）。"),
      { signIn: "expired" },
    );
  }
  return key;
}

/**
 * One unit through the process-wide pacing: a shared in-flight cap, spacing and
 * 429 backoff (`./throttle.mjs`). Short units are also memoised and de-duplicated
 * across requests (`./memo.mjs`), so a label repeated on a page costs one call
 * and a re-sent request does not translate finished units again. The per-attempt
 * timeout starts when a call is sent, not while it waits in the queue.
 */
function translateCore({ core, target, auth, signal, requestTimeoutMs }) {
  const run = (sig) =>
    sharedThrottle.run(
      () =>
        translateSegment({
          text: core,
          targetLang: target,
          auth,
          signal: combineSignals(timeoutSignal(requestTimeoutMs), sig),
        }),
      sig,
    );
  if (core.length > LIMITS.hyCacheUnitChars) return run(signal);
  const key = `${target}\u0000${core}`;
  const hit = sharedMemo.get(key);
  if (hit !== undefined) return Promise.resolve({ text: hit, detected: null });
  return sharedMemo.shared(key, run, signal).then((result) => {
    sharedMemo.set(key, result.text);
    return result;
  });
}

async function translateText({ text, target, auth, options, requestSignal }) {
  requestSignal?.throwIfAborted();
  if (text.length > LIMITS.hyTotalChars) {
    throw tooLarge(`Text exceeds ${LIMITS.hyTotalChars} characters.`);
  }
  const segments = splitUnits(text);
  const texts = collectTexts(segments);
  if (texts.length === 0) {
    throw invalid("Translation input is empty.", "empty_translation_input");
  }
  if (texts.some((unit) => unit.length > HY_MAX_CHARS)) {
    throw tooLarge(`单个翻译单元超过 ${HY_MAX_CHARS} 字符，请按段落拆分后再试。`);
  }

  // The `%%` batch separator and every blank line are owned by `splitUnits` /
  // `rebuild`; only `collectTexts` output is ever sent upstream.
  // `planBatches` is used for its size check only (four batches, 10,000
  // characters each). Units, not batches, are the unit of concurrency: the
  // upstream takes one segment per request, so a batch-wide loop would cap
  // throughput at four requests no matter what `maxConcurrency` says.
  void planBatches(texts, { chars: HY_MAX_CHARS, maxBatches: MAX_BATCHES });
  const stop = new AbortController();
  const totalSignal = combineSignals(timeoutSignal(options.totalTimeoutMs), requestSignal, stop.signal);
  const results = new Array(texts.length);
  const encoder = new TextEncoder();
  let outputBytes = 0;
  let firstError = null;
  let next = 0;
  const workers = Math.max(1, Math.min(options.maxConcurrency, texts.length));
  await Promise.all(
    Array.from({ length: workers }, async () => {
      try {
        while (!firstError && next < texts.length) {
          totalSignal?.throwIfAborted();
          const index = next++;
          const unit = texts[index];
          const { lead, core, trail } = splitPadding(unit);
          const translated = core
            ? lead +
              (
                await translateCore({
                  core,
                  target,
                  auth,
                  signal: totalSignal,
                  requestTimeoutMs: options.requestTimeoutMs,
                })
              ).text +
              trail
            : unit;
          outputBytes += encoder.encode(translated).byteLength;
          if (outputBytes > LIMITS.hyResponseBytes) {
            throw upstreamError("Translation output is too large.", "upstream_stream_error", 502);
          }
          results[index] = translated;
        }
      } catch (error) {
        if (!firstError) {
          firstError = error;
          stop.abort(error);
        }
      }
    }),
  );
  if (firstError) throw firstError;

  const flat = results;
  if (flat.length !== texts.length) {
    throw upstreamError("Hy 返回的译文数量不完整。", "upstream_incomplete_result");
  }
  const content = rebuild(segments, flat);
  if (encoder.encode(content).byteLength > LIMITS.hyResponseBytes) {
    throw upstreamError("Translation output is too large.", "upstream_stream_error", 502);
  }
  return content;
}

export { resolveHyTarget, requireModel, MODEL_ID };

/** The Worker shell reuses this exact path: same splitting, same batching. */
export async function translateHyText(args) {
  return translateText(args);
}

export const HyTranslatePlugin = async (_input, rawOptions) => {
  const options = parseOptions(rawOptions);

  return {
    config: async (cfg) => {
      cfg.provider ??= {};
      cfg.provider[HY_PROVIDER] ??= {
        name: "腾讯 Hy 翻译（免登录）",
        npm: "@ai-sdk/openai-compatible",
        api: HY_BASE_URL,
        models: models(),
      };
    },

    auth: {
      provider: HY_PROVIDER,
      // Anonymous identities need no account, so the host may hold several and
      // rotate them through its router. Every login mints a new device id, and the
      // key *is* that device id; there is deliberately no `single` flag.
      maxConcurrency: options.maxConcurrency,
      methods: [
        {
          type: "api",
          label: "腾讯 Hy 翻译（匿名登录，无需账号）",
          prompts: [
            {
              type: "text",
              key: "placeholder",
              message: "直接回车即可，无需填写任何内容。",
              placeholder: "（留空，直接回车）",
            },
          ],
          async authorize() {
            const deviceId = newId();
            try {
              const client = createHyAuth({ deviceId });
              await client.authorize();
              CLIENTS.set(deviceId, client);
              return { type: "success", key: deviceId, metadata: { deviceId } };
            } catch (error) {
              return {
                type: "failed",
                error:
                  error instanceof ServiceError
                    ? error.message
                    : "Hy 匿名登录失败，请稍后重试。",
              };
            }
          },
        },
      ],

      async usage(getAuth) {
        // A signed-out or offline panel must still render: usage is cosmetic.
        const auth = await getAuth().catch(() => null);
        if (!auth || auth.type !== "api" || typeof auth.key !== "string" || !auth.key.trim()) {
          return { plan: "匿名（未登录）", windows: [] };
        }
        try {
          const credentials = await clientFor(auth.key.trim()).authorize();
          return { plan: "匿名（免登录）", user: credentials.userId, windows: [] };
        } catch {
          return { plan: "匿名（免登录）", windows: [] };
        }
      },

      async loader(getAuth) {
        return {
          baseURL: HY_BASE_URL,
          apiKey: PLACEHOLDER_KEY,
          async fetch(url, init) {
            const request = new Request(url, init);
            try {
              const { protocol, adapted } = await readAdaptedRequest(request, {
                baseURL: HY_BASE_URL,
                maxBodyBytes: MAX_BODY_BYTES,
                options,
              });
              requireModel(adapted.model);
              const model = echoModel(adapted.model);
              const stripped = stripInstruction(adapted.text);
              const tag = resolveHyTarget({
                explicit: adapted.target,
                instruction: stripped.instruction,
                contexts: adapted.contexts,
                fallback: options.targetLang,
              });
              if (!tag) {
                const asked = adapted.target ?? options.targetLang;
                throw invalid(
                  asked
                    ? `Hy 不支持目标语言 ${asked}。可用：${hyLanguageList()}`
                    : `请指定目标语言。Hy 支持：${hyLanguageList()}`,
                  "target_lang",
                );
              }
              const target = tag;

              const auth = clientFor(credentialOf(await getAuth()));
              const content = await translateText({
                text: stripped.body,
                target,
                auth,
                options,
                requestSignal: request.signal,
              });

              const id = newId();
              if (adapted.stream) {
                return new Response(
                  renderStream(protocol, {
                    id,
                    model,
                    content,
                    includeUsage: adapted.includeUsage,
                  }),
                  {
                    headers: {
                      "Content-Type": "text/event-stream; charset=utf-8",
                      "Cache-Control": "no-cache",
                    },
                  },
                );
              }
              return Response.json(
                renderResponse(protocol, {
                  id,
                  model,
                  content,
                  usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
                }),
              );
            } catch (error) {
              const aborted = abortError(error, { requestSignal: request.signal });
              // `abortError`'s timeout message is Doubao's; keep the code, fix the text.
              const timedOut =
                aborted?.code === "upstream_timeout"
                  ? upstreamError("Hy request timed out.", "upstream_timeout", 504)
                  : aborted;
              return failure(timedOut ?? error);
            }
          },
        };
      },
    },

    provider: {
      id: HY_PROVIDER,
      async models(provider) {
        return provider?.models ?? models();
      },
    },
  };
};

