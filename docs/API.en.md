# 译栈·LingoStack API and Configuration Reference

[简体中文](API.md) · [Project home](../README.en.md) · [Operations](OPERATIONS.en.md) · [Development](DEVELOPMENT.en.md) · [Behavior contract](../CONTRACT.md)

This document describes the current implementation, not the complete OpenAI SDK feature set. LingoStack sends only the **last plain-text `user` message** to a translation service. `system` / `developer` messages supply target-language hints only. It is not a general chat, tool-calling, or arbitrary-prompt backend. See the [project home](../README.en.md) for client setup; the reference below distinguishes the magpie plugin from the standalone Worker.

## 1. Two deployment shapes

| Item | magpie plugin | Cloudflare Worker |
| --- | --- | --- |
| Package / identity | Root package `lingostack`; providers `doubao-translation` and `txhy-translate` | Package `lingostack-worker`; `wrangler.name` is `lingostack` |
| API entry | Host loader intercepts local placeholder origins; not a standalone public HTTP service | Your deployed HTTPS origin, for example `https://lingostack.example.com/v1` |
| Doubao baseURL | `https://doubao-translation.invalid/v1`, unchanged | Clients use their own Worker `/v1`, not the placeholder origin |
| Hy baseURL | `https://txhy-translate.invalid/v1`, unchanged | Same Worker `/v1`, selected by `model` |
| Credentials | Host-managed Doubao Cookie / anonymous Hy deviceId | Client supplies `API_KEY`; Doubao Cookie is a Worker secret; Hy signs in anonymously |
| Model discovery | Static provider/loader model tables, independent of successful online Cookie validation | `/v1/models` lists three Doubao models and one Hy model |
| Request adaptation | Shared, stricter [protocols adapter](../src/protocols.mjs) | Separate [Worker HTTP shell](../worker/src/worker-entry.mjs), with some looser checks |

The host intercepts the `.invalid` origins. They are not real translation endpoints. Do not put a Doubao Cookie in the client's `Authorization` header.

## 2. Routes, methods, and authentication

### Plugin loader

- Handles only `POST /v1/chat/completions` on the corresponding provider origin. Path matching is case-sensitive, trailing `/` is accepted, and query strings do not affect recognition.
- A mismatched origin, method, or path produces `400 / invalid_request`, not the Worker's `404 / 405`.
- The body must be a JSON object. There is no loader HTTP implementation of `/v1/responses`, `/v1/messages`, `/health`, or `GET /v1/models`. Any host gateway authentication, routing, or model-list endpoint is outside this loader's API.
- Doubao obtains its Cookie from the host's `getAuth()` value with `type: "api"` / `key`; Hy obtains its saved deviceId from the same structure. An incoming Bearer token does not become either credential.

### Worker

| Route | Method | Authentication | Actual behavior |
| --- | --- | --- | --- |
| `/health` | `GET` | None | `{"status":"ok","runtime":"cloudflare-workers"}`; checks shell responsiveness only, not API Key, Cookie, or upstream |
| Any path | `OPTIONS` | None | `204` CORS preflight; no route validation |
| `/v1/models` | Prefer `GET` | API Key | Currently has no method restriction; methods other than the earlier-handled `OPTIONS` also return the list |
| `/v1/chat/completions` | `POST` | API Key | Translation; other methods produce `405 / method_not_allowed` |
| Other paths | Any non-`OPTIONS` | Routing is checked first | `404 / not_found`, including a trailing `/` on `/v1/chat/completions/` |

`API_KEY` must contain at least 16 characters and no whitespace; invalid configuration produces `503 / configuration_error`. Clients supply `Authorization: Bearer <API_KEY>` or `x-api-key: <API_KEY>`. A value matching the Bearer syntax takes precedence over `x-api-key`: **an incorrect Bearer token masks a correct `x-api-key`**. A mismatched key produces `401 / unauthorized`. Query parameters do not supply authentication or request options.

All Worker responses include `x-request-id` and CORS: origin `*`; methods `POST, GET, OPTIONS`; allowed headers `authorization, content-type, x-api-key, x-doubao-target-lang, x-doubao-scene, x-doubao-context-mode`; exposed headers `retry-after, x-request-id`. There is no additional application-level per-key request-rate or daily-quota controller here. Per-translation concurrency is not a global concurrency limit across incoming requests.

## 3. Request body and compatibility boundaries

Both shapes require a JSON object. Send `Content-Type: application/json`; the current implementation does not require that header before attempting JSON parsing.

| Field | Plugin | Worker |
| --- | --- | --- |
| `messages` | Nonempty array; each role must be `system / developer / user / assistant`; every entry is validated, even unused history | Array of objects; selects the last `role: "user"`; unrelated content in other roles is generally ignored |
| `content` | String, or an array containing only `{ "type": "text", "text": "…" }`; parts are concatenated without inserted newlines; only assistant may be null | Selected user must be a string; collects only string system/developer content; no text-parts array conversion |
| Translated message | Last user must be nonblank; previous user/assistant turns are not forwarded as translation context | Also translates only the last user; blank input ultimately produces `empty_translation_input` |
| `model` | Missing/null/exact empty string selects the default; a nonempty non-string produces `400 / invalid_request` | Non-string or trimmed blank selects default Doubao; a recognizable string Hy ID selects Hy |
| `target_lang` | String, with precedence below; nonempty non-string produces `400 / invalid_request` | Nonempty values enter language resolution; unknown Doubao target produces `400 / unsupported_target_language`, Hy produces `400 / target_lang` |
| `stream` | Only exact `true` enables SSE; other values behave as false | Must be boolean if present; null also produces `400 / invalid_request` |
| `stream_options.include_usage` | Only exact `true` adds a usage SSE frame; other values ignored | Same |
| `doubao_scene` | Overrides the scene header; Hy validates its format but does not use its value | Ignored; Doubao reads only header / env, Hy does not read the scene |
| Sampling fields such as `temperature / top_p / max_tokens / stop / seed` | Not implemented; ignored | Not implemented; ignored |
| Other body fields such as `source_lang / instructions / context_mode / api_key` | Not implemented; ignored; do not replace headers or authentication | Same; ignored fields do not imply support for their associated capabilities |

The plugin explicitly checks these capabilities:

- Top-level `tools, functions, function_call, conversation, reasoning, reasoning_effort, background, audio, prediction, prompt`, and message fields `tool_calls, function_call, audio, tool_call_id, image_url`: a populated value produces `400 / unsupported_feature`, with the field name as `param`.
- “Populated” excludes `null / undefined / false / "" / [] / {}`. For example, plugin `tools: []` passes, but `tools: [{}]` produces an error.
- A populated `tool_choice` must be `"none"`; populated `thinking` must have `type: "disabled"`; non-null `n` must be numeric `1`; populated `modalities` must be an array containing only `"text"`; populated `response_format` must have `type: "text"`.
- Image/audio content parts, the `tool` role, and other non-text content produce `unsupported_input`; malformed structures may produce `invalid_request`.

The Worker rejects only the **presence** of top-level `tools / functions / reasoning` with `400 / unsupported_feature`, even for `null / false / []`. It does not perform the plugin's equivalent checks for other capability fields: `n`, `response_format`, or message-level `tool_calls`, for example, may be ignored. It also applies an HTML/YAML-wrapper heuristic: selected text starting with `<yaml` / `<text`, or matching certain HTML tag forms, produces `400 / unsupported_input`. This is not a general HTML parser, and the plugin has no corresponding check. Send plain-text translation templates; permissive checks do not enable chat or tool execution.

## 4. Model IDs, aliases, and response model

| Provider / Worker branch | Canonical model | Compatible input | Default and response |
| --- | --- | --- | --- |
| Doubao | `doubao-translation` | Compatible aliases `doubao-ai`, `doubao-ai-translation` | Default Doubao engine |
| Doubao | `volcengine-translate` | Canonical ID | Upstream Volcengine translation branch |
| Doubao | `microsoft-translator` | Canonical ID | Upstream Microsoft translation branch |
| Hy | `hy-translation` | Legacy alias `hy` | Default in the Hy plugin; Worker needs a Hy ID to select its Hy branch |

Doubao ID matching is case-insensitive and accepts the final `/` segment of `provider/model`, such as `doubao-translation/doubao-ai`. Hy splits on `/ : @ #` or whitespace and matches if any segment is `hy-translation` or `hy`, for example `txhy-translate:hy@slot`. Unknown models produce `404 / model_not_found`.

**The response `model` differs:** plugin Doubao preserves the adapted client model verbatim (`null` when omitted, even though the default engine was used). Worker Doubao returns the canonical ID. Both Hy shapes echo the trimmed client ID, or `hy-translation` by default; they do not silently replace `hy` with the canonical ID. Model discovery lists only canonical IDs. Displayed token/context values are conservative host budgets, not actual upstream token allowances; section 7 defines enforced input limits.

## 5. Target language, header precedence, and instruction stripping

### Resolution order

For ordinary nonempty values, both upstreams short-circuit in this order:

1. Explicit target: body `target_lang`, then `x-doubao-target-lang` (Hy reuses this historical header name).
2. A recognizable translation directive at the beginning of the last user message.
3. Recognizable target-language hints in all string `system / developer` messages.
4. Configured default: plugin Doubao `targetLang`; plugin Hy `hyTargetLang ?? targetLang`, then `zh`; Worker `DOUBAO_DEFAULT_TARGET_LANG` / `HY_DEFAULT_TARGET_LANG`, respectively, defaulting to `zh`.

**Empty-value behavior differs. Do not send an empty target to express header precedence:**

| Body `target_lang` | Plugin | Worker |
| --- | --- | --- |
| Missing or null | Reads header | Reads header |
| `""` | Reads header | Masks header; proceeds to directive / context / configuration |
| `"   "` | Masks header; proceeds to directive / context / configuration | Same |

An unknown **explicit nonempty target** produces an error rather than fallback. Unknown directive/context language hints are skipped. Multiple recognized, conflicting system/developer targets produce `400 / invalid_request`. A successful explicit target or user directive short-circuits later context processing, including its conflict check. A system message containing only `"Japanese"` is not a target directive; use recognizable wording such as `Translate into Japanese`.

Language names, common region codes, and aliases are defined by the [Doubao language resolver](../src/lang.mjs) and [native Hy mapping](../src/hy/langs.mjs); the [project home](../README.en.md) lists client labels. Preserve upstream differences: Hy `yue` is Cantonese, and its canonical Traditional Chinese code is `zh-TR` (including mappings from `zh-TW / zh-Hant`). Doubao's shared normalization folds Cantonese / `yue` into `zh`. Upstreams determine the source language automatically; body `source_lang` has no effect.

### Directives select the target; they are not forwarded as prompts

At the **absolute beginning** of the user content, the parser recognizes prefixes such as `Translate into Chinese:`, `Please translate to French:`, and `翻译成日语：`. A colon-free directive occupying its own first line is also recognized when followed by a body. Matching removes the directive and following initial newlines from the translation source. For example:

```json
{
  "model": "doubao-translation",
  "messages": [{"role": "user", "content": "Translate into Chinese:\nHello, world!"}]
}
```

The translated source is `Hello, world!`. A matching prefix is stripped even if the body explicitly selects another target; the explicit target simply wins resolution. A prefix naming an unknown language may also be stripped before falling back to context/configuration. Directive-only text with no following body, arbitrary indentation, and unmatched wording are not guaranteed to be stripped; they remain ordinary source text. This is not an arbitrary natural-language prompt parser.

## 6. Separators and context mode

Only the `x-doubao-context-mode` header selects a mode; body `context_mode` has no effect. The plugin and Worker Doubao trim/lowercase values and accept `default / subtitle / subtitle-context`.

| Mode | Doubao | Hy |
| --- | --- | --- |
| `default` | Each nonblank line is a translation unit; blank lines, newlines, and standalone `%%` stay local for reconstruction | Always uses this splitting; sends one request per unit and restores each unit's leading/trailing whitespace |
| `subtitle` | Splits cues only at standalone `%%`, retaining newlines within each cue | Does not implement subtitle mode |
| `subtitle-context` | Splits cues, stitches sentences using punctuation/length thresholds, translates them, and approximately redistributes output across cues | Does not stitch or redistribute across cues |

`%%` must occupy its own line, allowing spaces/tabs around it. Inline `a %% b` is not a separator. Separator lines stay local rather than being sent upstream. In `default` mode, blank lines and inter-line breaks also stay local. Doubao `subtitle` / `subtitle-context` send in-cue line breaks and blank lines upstream with the text; their fidelity depends on the upstream response, not a verbatim line-preservation guarantee. Cue boundaries in both subtitle modes are reconstructed locally. This is not an SRT/VTT parser and does not parse or specially protect timestamps.

Compatibility boundary: Hy plugin ignores the mode's translation semantics but still uses the common adapter, so an **invalid mode produces an error**. Worker Hy ignores the header entirely, even invalid values. Real HTTP/loader requests use standard `Headers`, which strip leading/trailing HTTP whitespace. A mode header containing only spaces/tabs therefore becomes an empty string and selects `default` in both the plugin and Worker Doubao. The roughly 800-character `subtitle-context` threshold is checked **after adding a cue**; it is not a hard per-cue limit or a guarantee of semantic/timeline-perfect alignment.

Scene affects only Doubao: plugin precedence is `body.doubao_scene → x-doubao-scene → rawOptions.scene → 2`; Worker precedence is `x-doubao-scene → DOUBAO_DEFAULT_SCENE → 2`. Plugin body/header accepts numbers 1–6 or single-digit strings; Worker converts its header with `Number()` and then checks integer 1–6. Invalid request scenes produce `400 / invalid_request`; invalid Worker env scene produces `503 / configuration_error`. Plugin Hy still validates scene format, but its upstream always uses its own `web_auto` scene. Worker Hy does not read scene values.

## 7. Limits and units of measurement

Configurable defaults and hard limits are defined in the [plugin entry](../src/index.mjs), [Hy plugin](../src/hy/plugin.mjs), [Worker entry](../worker/src/worker-entry.mjs), and shared [LIMITS](../src/limits.mjs). These are current implementation limits, not upstream service promises.

| Limit | Doubao | Hy |
| --- | --- | --- |
| Raw plugin JSON body | 2 MiB | 2 MiB |
| Raw Worker JSON body | 256 KiB | 256 KiB |
| Total source after stripping directive | 20,000 | 40,000 |
| One translation unit | 10,000 | 10,000 |
| Planned units after splitting/stitching | At most 200 | At most 200, indirectly enforced by the shared planner |
| Local batch planning | At most 50 units and 10,000 characters per batch; at most 4 batches | Same capacity checks, but Hy has no batch upstream endpoint and sends individual units |
| Raw upstream response read | 512 KiB per request | 512 KiB per request |
| Final translated text | Worker 256 KiB; Doubao plugin has no additional combined-output byte cap | 256 KiB in plugin and Worker |

“Characters” means JavaScript string `.length`, i.e. UTF-16 code units; an emoji need not count as one. Total source includes locally retained separators/whitespace, while batch character counts include only submitted units. KiB/MiB use powers of 1024 and measure raw UTF-8 bytes; JSON escaping also counts against the body cap.

Batches are greedily packed in source order. Unit distribution can require more than four batches and produce `413 / request_too_large` even below the total-source cap. Stitching still obeys translation-unit limits. Oversized upstream responses or translated output produce `502 / upstream_stream_error`, not input `413`. Reduce source length, line length, or unit count rather than increasing `max_tokens`.

## 8. Configuration reference

### Plugin package-level rawOptions

Numeric settings come from the plugin constructor's second argument, `rawOptions`; the host gives the same package-level object to both providers. `input.magpie.options(provider)` is for declared per-provider boolean switches, not numeric settings. Neither current provider declares `auth.options` boolean switches. These options are not Worker environment variables.

| rawOptions key | Default | Valid values / scope |
| --- | --- | --- |
| `targetLang` | `zh` | Doubao default target; Hy also reads it when `hyTargetLang` is absent |
| `scene` | `2` | Integer 1–6; Doubao only |
| `maxConcurrency` | `4` | Integer 1–4; Doubao batch concurrency per request; also passed to host auth concurrency declaration |
| `requestTimeoutMs` | `45000` | Integer 1000–600000; timeout per Doubao batch |
| `totalTimeoutMs` | `180000` | Integer 1000–3600000; total Doubao translation timeout |
| `authTimeoutMs` | `10000` | Integer 1000–120000; Doubao login account-info check |
| `maxRetries` | `1` | Integer 0–10; shared Doubao network/5xx retry budget |
| `hyTargetLang` | `hyTargetLang ?? targetLang`, then `zh` | Independent Hy default target; an explicit empty string masks the shared value and then falls back to `zh` |
| `hyMaxConcurrency` | `6` | Integer 1–16; Hy unit-request concurrency; does not inherit `maxConcurrency`, and is also capped by the process-wide in-flight limit of 8 (in the plugin a larger value is held to 8 by the throttle; in the Worker, `HY_MAX_CONCURRENCY` above 8 returns 503) |
| `hyRequestTimeoutMs` | `60000` | Integer 1000–600000; timeout per Hy unit; does not inherit `requestTimeoutMs` |
| `hyTotalTimeoutMs` | `300000` | Integer 1000–3600000; total Hy translation timeout; does not inherit `totalTimeoutMs` |

Integers and numeric strings are accepted. Invalid, fractional, or out-of-range numeric values **fall back to defaults, not clamp**. Language settings are trimmed; empty values fall back, while unknown nonempty languages are preserved until a request reports `400`. This illustrates the source options, not a standalone configuration-file format:

```json
{
  "targetLang": "zh",
  "scene": 2,
  "maxConcurrency": 4,
  "requestTimeoutMs": 45000,
  "totalTimeoutMs": 180000,
  "authTimeoutMs": 10000,
  "maxRetries": 1,
  "hyTargetLang": "yue",
  "hyMaxConcurrency": 6,
  "hyRequestTimeoutMs": 60000,
  "hyTotalTimeoutMs": 300000
}
```

### Worker env / secrets

| Name | Default / validation | Purpose |
| --- | --- | --- |
| `API_KEY` | Required, at least 16 characters, no whitespace | Client authentication for both translation branches and model discovery; use a secret |
| `DOUBAO_SESSION_ID` | Cookie credential required for Doubao requests | Overrides legacy `DOUBAO_COOKIE`; accepts a sessionid value, Cookie header, or browser Cookie JSON; use a secret |
| `DOUBAO_COOKIE` | Legacy name | Read only when `DOUBAO_SESSION_ID` is null/missing; an empty primary value masks it |
| `DOUBAO_DEFAULT_TARGET_LANG` | `zh` | Doubao default target only |
| `DOUBAO_DEFAULT_SCENE` | `2`; integer 1–6 | Doubao only; validated when not overridden by the request; invalid value produces `503` |
| `DOUBAO_MAX_CONCURRENCY` | `4`; integer 1–4 | Doubao only; invalid value produces `503`, not clamping |
| `HY_MAX_CONCURRENCY` | `6`; integer 1–8 | Hy unit concurrency only; invalid value produces `503`, not clamping |
| `HY_DEFAULT_TARGET_LANG` | `zh` | Hy default target only; does not inherit Doubao configuration |

Hy does not need a Doubao Cookie; it generates an anonymous deviceId within the isolate and reuses its token. Hy concurrency is set by `HY_MAX_CONCURRENCY` (integer 1–8, default 6); the Worker has no configurable timeout or `MAX_RETRIES` env option, and assigning those names does not change this implementation. See [Worker configuration](../worker/wrangler.jsonc) and [operations](OPERATIONS.en.md). Cloudflare vars/secrets belong to a specific environment and are not inherited by named environments; see [Cloudflare environments](https://developers.cloudflare.com/workers/wrangler/environments/). Store credentials as secrets, not public vars.

### Actual timeouts and retries

| Path | Default total translation timeout | Default individual upstream timeout | Login check |
| --- | --- | --- | --- |
| Doubao plugin | **180 s** | **45 s**, per batch including its retries | Account-info check defaults to configurable 10 s |
| Hy plugin | **300 s** | **60 s**, per unit | Anonymous login fixed at 10 s |
| Worker Doubao / Hy | **90 s**, fixed | **45 s**, fixed | Hy anonymous login fixed at 10 s |

These are translation-task timers in the code, not whole-request wall-clock budgets starting with HTTP body receipt, and not a statement of Cloudflare platform limits. Caller cancellation maps to `499` first; task/upstream timeout maps to `504`. A first failure cancels sibling work for that request while retaining the original error. Hy anonymous login is shared single-flight; cancellation of one waiter does not cancel login for other waiters.

Doubao shares one default retry across network failures/HTTP 5xx (configurable in the plugin); cancellation and timeout do not use that retry. A plain Doubao HTTP 429 is retried up to 2 times with backoff by the process-wide throttle (`src/doubao-throttle.mjs`, generic implementation in `src/throttle.mjs`); if it still fails, a 429 with `Retry-After` is returned (the upstream's own value when it asks for a longer wait, otherwise synthesized). The SSE risk-control quota codes (710022002 / 710022013) are never retried. Hy shares one network/5xx retry and separately refreshes anonymous login once after 401/403; repeated authentication failure becomes `sign_in_expired`. A Hy 429 is retried up to 3 times with jittered backoff by the process-wide throttle (`src/hy/throttle.mjs`); if it still fails, a 429 with a synthesized `Retry-After` is returned. Arbitrary SSE/application errors are not automatically retried.

## 9. JSON and SSE responses

Example non-streaming response:

```json
{
  "id": "chatcmpl_example",
  "object": "chat.completion",
  "created": 1700000000,
  "model": "doubao-translation",
  "choices": [{"index": 0, "message": {"role": "assistant", "content": "你好，世界！"}, "finish_reason": "stop"}],
  "usage": {"prompt_tokens": 0, "completion_tokens": 0, "total_tokens": 0}
}
```

`stream: true` **waits for all translation, reconstruction, and limit checks before returning buffered SSE**. It is not token streaming or upstream SSE passthrough. The sequence is fixed:

1. One `chat.completion.chunk` whose `delta` contains `role: "assistant"` and the entire `content`, with `finish_reason: null`.
2. An empty `delta` with `finish_reason: "stop"`.
3. Only when `stream_options.include_usage === true`, a usage frame with `choices: []`.
4. `data: [DONE]`.

All three `usage` values are always `0`: unmeasured, not proof of zero consumption. There is no live token counter or remaining-request counter. Errors before translation completes remain ordinary JSON errors with HTTP statuses, not SSE error events. Worker JSON/SSE uses `Cache-Control: no-store`; plugin SSE uses `no-cache`.

## 10. Error shape, status, and sign-in hints

The shared envelope comes from [errors](../src/errors.mjs):

```json
{
  "error": {
    "message": "Translation input is empty.",
    "type": "invalid_request_error",
    "code": "empty_translation_input",
    "param": null
  }
}
```

Normally, `401 → authentication_error`, `429 → rate_limit_error`, `499 → request_cancelled`, other `<500 → invalid_request_error`, and `>=500 → api_error`. `param` identifies a field where supplied, otherwise null; most Worker shell errors do not set it. Unknown internal exceptions become `500 / internal_error` without a stack trace.

| Status / code | Meaning and differences |
| --- | --- |
| `400 / invalid_request` | JSON/field format, invalid mode/scene, conflicting language contexts, etc.; also plugin route/method errors |
| `400 / unsupported_feature`, `unsupported_input` | Capability fields or non-text input; validation differs as documented in section 3 |
| `400 / empty_translation_input` | No translatable source/units after stripping; plugin originally blank user content may fail earlier with `unsupported_input` |
| `400 / unsupported_target_language` | Unknown Doubao target; Hy uses `400 / target_lang` |
| `401 / unauthorized` | Missing/incorrect incoming Worker API Key |
| `401 / cookie_missing`, `cookie_invalid` | Plugin Doubao is not signed in / local Cookie syntax is invalid |
| `401 / sign_in_missing`, `device_id_missing`, `sign_in_expired` | Missing Hy identity / expired anonymous login; `sign_in_failed` is usually `502` |
| `404 / model_not_found` | Unsupported model; plugin sets `param: "model"`, Worker usually null |
| `404 / not_found`, `405 / method_not_allowed` | Worker route or translation-method error |
| `413 / request_too_large` | Body, source, unit, or batch-planning limit exceeded |
| `429 / upstream_rate_limit` | Doubao HTTP 429; returned after up to 2 retries, with the upstream `Retry-After` when it asks for a longer wait, otherwise a synthesized one |
| `429 / upstream_quota_exceeded` | Doubao SSE quota code; no synthesized `Retry-After` |
| `429 / upstream_rate_limited` | Hy HTTP 429; note the final `d`; returned after retries are exhausted, with a synthesized `Retry-After` (seconds) |
| `499 / request_cancelled`, `504 / upstream_timeout` | Caller cancellation / upstream or task timeout |
| `502 / upstream_auth_error` | Explicit Doubao expired-auth business code; **plugin changes HTTP status to 401**, Worker keeps 502 |
| `502 / upstream_http_error`, `upstream_network_error` | Other upstream HTTP/network failure; ordinary Doubao HTTP 401/403 may also use the former, not automatically signify expired Cookie |
| `502 / upstream_stream_error`, `upstream_incomplete_result` | Oversized/malformed stream, bad indexes, or missing translation results; oversized Worker output also uses the former |
| `400 / upstream_rejected`, `content_filtered` | Hy upstream input rejection/content filtering |
| `502 / upstream_bad_response`, `empty_translation`, `upstream_error`, `sign_in_failed` | Hy malformed/empty translation, SSE application error, or anonymous-login failure |
| `503 / configuration_error` | Missing/invalid Worker secret/env; health checks alone do not exercise this validation |

The plugin's [makeFailure](../src/plugin-kit.mjs) adds sign-in headers **by code set**: Doubao `cookie_missing / cookie_invalid / upstream_auth_error`, and Hy `device_id_missing / sign_in_expired`, return `X-Magpie-Sign-In: expired`. Although Hy `sign_in_missing` is a 401, it is not in this set and currently lacks that header. The Worker never adds this host-specific header.

One subtlety: the plugin builds the error body before overriding the HTTP status for expired sign-in. Therefore, an upstream 502 `upstream_auth_error` may finally be **HTTP 401 with `error.type: "api_error"`**, not a recomputed `authentication_error`. Clients should use HTTP status, stable `error.code`, and sign-in headers together rather than only matching messages or types.

## 11. curl examples

These illustrate Worker clients only. The domain and Key are placeholders; plugin clients should use their host's entry point and model configuration. No real requests are made here. Assume your local shell already contains your `LINGOSTACK_API_KEY`; do not put an upstream Cookie in these commands.

### Doubao: explicit target and plain text

```sh
curl -sS 'https://lingostack.example.com/v1/chat/completions' \
  -H "Authorization: Bearer ${LINGOSTACK_API_KEY}" \
  -H 'Content-Type: application/json' \
  --data-raw '{"model":"doubao-translation","target_lang":"zh","messages":[{"role":"user","content":"Hello, world!"}]}'
```

### Hy: legacy alias with Cantonese preserved

```sh
curl -sS 'https://lingostack.example.com/v1/chat/completions' \
  -H "Authorization: Bearer ${LINGOSTACK_API_KEY}" \
  -H 'Content-Type: application/json' \
  --data-raw '{"model":"hy","target_lang":"yue","messages":[{"role":"user","content":"How are you today?"}]}'
```

### Doubao: standalone %% cues, retaining in-cue line breaks

```sh
curl -sS 'https://lingostack.example.com/v1/chat/completions' \
  -H "Authorization: Bearer ${LINGOSTACK_API_KEY}" \
  -H 'Content-Type: application/json' \
  -H 'x-doubao-target-lang: ja' \
  -H 'x-doubao-context-mode: subtitle' \
  -H 'x-doubao-scene: 2' \
  --data-raw '{"model":"doubao-translation","messages":[{"role":"user","content":"First cue.\nSecond line in the same cue.\n%%\nNext cue."}]}'
```

### SSE: buffered full translation with a zero-usage frame

```sh
curl -N 'https://lingostack.example.com/v1/chat/completions' \
  -H "Authorization: Bearer ${LINGOSTACK_API_KEY}" \
  -H 'Content-Type: application/json' \
  --data-raw '{"model":"hy-translation","target_lang":"en","stream":true,"stream_options":{"include_usage":true},"messages":[{"role":"user","content":"你好，世界！"}]}'
```

## 12. Further verification

- Behavior and regression expectations: [CONTRACT](../CONTRACT.md).
- HTTP / strict capability adaptation: [protocols](../src/protocols.mjs), [plugin-kit](../src/plugin-kit.mjs), [Worker entry](../worker/src/worker-entry.mjs).
- Upstream requests, Cookie, and retries: [Doubao](../src/doubao.mjs), [Hy upstream](../src/hy/upstream.mjs).
- Languages, splitting, and limits: [lang](../src/lang.mjs), [Hy langs](../src/hy/langs.mjs), [units](../src/units.mjs), [limits](../src/limits.mjs).
- Credential rotation, deployment, troubleshooting, and updates: [operations](OPERATIONS.en.md); local verification and architecture: [development](DEVELOPMENT.en.md).
