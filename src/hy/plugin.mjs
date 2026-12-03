// Second provider of this package: 腾讯 Hy 翻译 (Hunyuan translate), anonymous.
//
// The host loads every function a plugin module exports, so `HyTranslatePlugin`
// next to `default` registers a second provider without touching the Doubao
// one. The kernel (protocols / units / lang) is shared; only the upstream and
// its credential differ.
//
// Protocol reference: magpie-hy-translate (MIT, Copyright (c) 2026 cdredfox).

import { abortError, errorPayload, invalid, ServiceError, tooLarge, upstreamError } from "../errors.mjs";
import { adaptRequest, protocolOf, renderResponse, renderStream } from "../protocols.mjs";
import { collectTexts, planBatches, rebuild, splitUnits } from "../units.mjs";
import { languageFromContexts, languageFromInstruction, stripInstruction } from "../lang.mjs";
import { HY_MAX_CHARS, createHyAuth, translateSegment } from "./upstream.mjs";
import { hyLanguageList, toHyLang } from "./langs.mjs";

// `crypto.randomUUID` is a global in Node 19+, Bun and Workers; importing
// `node:crypto` would keep this module out of the Worker bundle.
const newId = () => globalThis.crypto.randomUUID();

export const HY_PROVIDER = "txhy-translate";
/** A local origin the gateway can call; the real host only appears in `fetch`. */
export const HY_BASE_URL = "https://txhy-translate.invalid/v1";
const PLACEHOLDER_KEY = "hy-anon";
const MAX_BODY_BYTES = 2 * 1024 * 1024;
const MAX_BATCHES = 4;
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
  // Same default as Doubao. Hy has no batch endpoint, so this is the only
  // speed lever, but the two providers stay on one number unless overridden.
  maxConcurrency: 4,
  requestTimeoutMs: 60000,
  totalTimeoutMs: 300000,
  targetLang: "zh",
};

function pickInt(value, fallback, { min, max }) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) return fallback;
  return n;
}

function parseOptions(raw) {
  const value = raw && typeof raw === "object" ? raw : {};
  // magpie hands the *same* package-level options object to every provider
  // function of a package, and only boolean switches are per provider. Hy
  // therefore reads namespaced keys (`hyMaxConcurrency`, …) and falls back to
  // its own defaults, never to the Doubao values under the same plain names.
  return {
    maxConcurrency: pickInt(value.hyMaxConcurrency, DEFAULTS.maxConcurrency, { min: 1, max: 16 }),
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
    targetLang: typeof (value.hyTargetLang ?? value.targetLang) === "string" &&
      (value.hyTargetLang ?? value.targetLang).trim()
      ? (value.hyTargetLang ?? value.targetLang).trim()
      : DEFAULTS.targetLang,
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

/** Cantonese and Traditional Chinese are Hy-native, and the shared resolver
 * folds both into `zh`; read them before it runs. */
function hyLanguageHint(value) {
  const text = String(value ?? "");
  if (!text) return null;
  if (/cantonese|粤语|粵語/i.test(text)) return "yue";
  if (/traditional chinese|繁体|繁體/i.test(text)) return "zh-TR";
  if (/\byue\b/i.test(text)) return "yue";
  if (/\bzh[-_ ]?tr\b/i.test(text)) return "zh-TR";
  return null;
}

function contextText(contexts) {
  if (!Array.isArray(contexts)) return "";
  return contexts
    .map((item) => (typeof item === "string" ? item : item?.text ?? ""))
    .join("\n");
}

function resolveHyTarget({ explicit, instruction, contexts, fallback }) {
  // An explicit Hy code wins: `yue` and `zh-TR` are valid here but not in the
  // Doubao tag space, so they must not go through `normalizeLanguage` first.
  const asked = String(explicit ?? "").trim();
  if (asked) {
    const direct = toHyLang(asked) ?? hyLanguageHint(asked);
    // An unknown explicit language must not silently become `zh`; the caller
    // turns `null` into a 400 that lists Hy's 38 codes.
    return direct;
  }
  // Priority: explicit > instruction > contexts > fallback. Each layer tries
  // the Hy-native hint first, then the shared extractor — a system message
  // saying "Cantonese" must not beat a user instruction saying "English".
  const hintedInstruction = hyLanguageHint(instruction);
  if (hintedInstruction) return hintedInstruction;
  // Ask the shared extractors, not `resolveTargetLanguage`: that one falls back
  // to `zh` when it finds nothing, which would override the user's own default.
  const fromInstruction = toHyLang(languageFromInstruction(instruction));
  if (fromInstruction) return fromInstruction;
  const hintedContexts = hyLanguageHint(contextText(contexts));
  if (hintedContexts) return hintedContexts;
  const { language, conflicting } = languageFromContexts(contexts ?? []);
  if (!conflicting) {
    const fromContexts = toHyLang(language);
    if (fromContexts) return fromContexts;
  }
  return toHyLang(fallback);
}

/** Keep a unit's own leading/trailing whitespace: upstream trims its input. */
function splitPadding(unit) {
  const lead = /^\s*/.exec(unit)[0];
  const trail = /\s*$/.exec(unit.slice(lead.length))[0];
  return { lead, core: unit.slice(lead.length, unit.length - trail.length), trail };
}

function timeoutSignal(ms) {
  return typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(ms) : undefined;
}

function combineSignals(...signals) {
  const usable = signals.filter(Boolean);
  if (usable.length === 0) return undefined;
  if (usable.length === 1) return usable[0];
  if (typeof AbortSignal.any === "function") return AbortSignal.any(usable);
  return usable[0];
}

function failure(error, protocol) {
  const value = error instanceof ServiceError ? error : null;
  const payload = errorPayload(error, "Hy translation failed.");
  const expired = value ? EXPIRED_CODES.has(value.code) : false;
  const status = expired ? 401 : payload.status;
  const body =
    protocol === "anthropic"
      ? { type: "error", error: { type: payload.body.error.type, message: payload.body.error.message } }
      : payload.body;
  const headers = { ...payload.headers };
  if (expired) headers["X-Magpie-Sign-In"] = "expired";
  return Response.json(body, { status, headers });
}

/** One auth client per saved identity, so a token survives across requests. */
const CLIENTS = new Map();
function clientFor(deviceId) {
  let client = CLIENTS.get(deviceId);
  if (!client) {
    client = createHyAuth({ deviceId });
    if (CLIENTS.size >= 16) CLIENTS.delete(CLIENTS.keys().next().value);
    CLIENTS.set(deviceId, client);
  }
  return client;
}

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

async function translateText({ text, target, auth, options, requestSignal }) {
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
  const totalSignal = combineSignals(timeoutSignal(options.totalTimeoutMs), requestSignal);
  const results = new Array(texts.length);
  let next = 0;
  const workers = Math.max(1, Math.min(options.maxConcurrency, texts.length));
  await Promise.all(
    Array.from({ length: workers }, async () => {
      while (next < texts.length) {
        const index = next;
        next += 1;
        const unit = texts[index];
        const { lead, core, trail } = splitPadding(unit);
        if (!core) {
          results[index] = unit;
          continue;
        }
        const signal = combineSignals(
          timeoutSignal(options.requestTimeoutMs),
          totalSignal,
          requestSignal,
        );
        const result = await translateSegment({
          text: core,
          targetLang: target,
          auth,
          signal,
        });
        results[index] = lead + result.text + trail;
      }
    }),
  );

  const flat = results;
  if (flat.length !== texts.length) {
    throw upstreamError("Hy 返回的译文数量不完整。", "upstream_incomplete_result");
  }
  return rebuild(segments, flat);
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
      // A re-login must replace the identity, not stack a second anonymous
      // account: the key *is* the device id.
      single: true,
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
            const requestUrl = new URL(request.url);
            const protocol = protocolOf(requestUrl.pathname);
            try {
              request.signal.throwIfAborted();
              if (
                requestUrl.origin !== new URL(HY_BASE_URL).origin ||
                request.method !== "POST" ||
                !protocol
              ) {
                throw invalid("Unsupported translation endpoint.");
              }
              const raw = await request.text();
              if (new TextEncoder().encode(raw).length > MAX_BODY_BYTES) {
                throw tooLarge("Translation request is too large.");
              }
              let body;
              try {
                body = JSON.parse(raw);
              } catch {
                throw invalid("Invalid request JSON.");
              }
              if (!body || typeof body !== "object" || Array.isArray(body)) {
                throw invalid("Invalid request body.");
              }

              const adapted = adaptRequest(protocol, body, {
                headers: request.headers,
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
              return failure(timedOut ?? error, protocol);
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

