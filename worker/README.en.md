<div align="center">

# Doubao + Tencent Hy Translation · Cloudflare Worker

Wrap the Doubao web app and Tencent Hunyuan (Hy) translation APIs into a Cloudflare Worker that serves an OpenAI-compatible, plain-text translation endpoint for any translation plugin that supports a custom provider.

OpenAI-compatible · plain text · stateless · MIT

[English](README.en.md) · [简体中文](README.md)

![Node](https://img.shields.io/badge/Node.js-24-339933?style=flat-square&logo=nodedotjs&logoColor=white)
![Worker](https://img.shields.io/badge/worker.js-40.8%20KB-333333?style=flat-square)
![Tests](https://img.shields.io/badge/tests-100%20passing-2EA44F?style=flat-square)
![License](https://img.shields.io/badge/license-MIT-blue?style=flat-square)

</div>

```text
translation plugin (Immersive Translate / Read Frog) ──► Worker (worker/) ──► Doubao web API
        OpenAI-compatible request                        auth · split · re-assemble  └► Tencent Hy anonymous API
```

> `worker/worker.js` is a **build artifact**, bundled by `worker/scripts/build.mjs` from the shared kernel in `src/` at the repo root. Change logic in `src/`, then run `npm run build`.

## Contents

[About](#about) · [Disclaimer](#disclaimer) · [Compliance](#compliance) · [Quick start](#quickstart) · [Configuration](#config) · [Client setup](#client) · [Subtitle modes](#modes) · [API reference](#api) · [Limits & timeouts](#limits) · [Errors & retries](#errors) · [Security](#security) · [Local development](#local) · [Troubleshooting](#troubleshoot) · [License](#license)

---

<a id="about"></a>

## About

The Worker receives OpenAI Chat Completions requests, splits the text into translation units, sends them to the Doubao web translation API, and re-assembles the results in order into an OpenAI response. Fully stateless, single-file deployment, zero third-party runtime dependencies.

| Good for | Not for |
| --- | --- |
| OpenAI-compatible plugins such as Immersive Translate and Read Frog | Prompt control, glossaries or custom styles |
| Full-page translation, batch subtitle translation, selection translation | Multi-turn chat, function calling, true token-by-token streaming |

> **This is not a general-purpose LLM gateway.** The upstream accepts only "text + target language"; prompts, glossaries, multi-turn context and tool calls have no effect, and `stream: true` is protocol-compatible faux-streaming.

The same repository also ships a **magpie plugin shape** (the repo root *is* the plugin) that installs into magpie with no deployment and no API key. **Both shapes share one source tree**: the plugin uses `src/` directly, and the Worker's `worker/worker.js` is bundled from `src/`, so `%%` splitting, subtitle stitching and error semantics are identical.

| | Worker (`worker/`) | magpie plugin (repo root) |
| --- | --- | --- |
| Deployment | Cloudflare Workers | Installed into magpie, no deployment |
| Reach | Public URL, usable from any device | Local machine only |
| Auth | `API_KEY` | magpie host |
| Protocol | OpenAI Chat | OpenAI Chat |
| Target languages | Doubao's 180 language tags / Hy's 38 native codes | Same |
| Request body ceiling | 256 KiB (see below) | 2 MiB |
| Source | `worker/worker.js` (build artifact) | `src/` (single source of truth) |

### Differences from the plugin shape

Both shapes share one kernel; the differences are only in the Worker's HTTP shell. The following are **intentional**, not defects:

| Behaviour | Worker | Plugin |
| --- | --- | --- |
| Request body ceiling | 256 KiB: derived from the 20,000-char limit (non-ASCII escaped as `\uXXXX` takes 6 bytes per code unit, ~120 KB worst case), so the character check, not the byte check, is what rejects oversized input | 2 MiB; the host already limits the body |
| HTML / YAML wrapping | `400 unsupported_input`: the upstream takes plain text only, and a wrapper would be treated as body text | No extra check; left to the upstream |
| Unsupported fields | Rejects only `tools` / `functions` / `reasoning` | `checkCapabilities` rejects a longer list (`previous_response_id`, `conversation`, `background`, structured `response_format`, `n > 1`, ...) |
| Retries | Fixed 1 (5xx / network errors) | `maxRetries` configurable, default 1 |
| Concurrency | `DOUBAO_MAX_CONCURRENCY` 1–4 | `maxConcurrency` 1–4 (capped by the 4-batch limit) |
| Model ids | Case-insensitive, accepts the `doubao-ai` alias and a `provider/model` prefix | Same |

<a id="disclaimer"></a>

## Disclaimer

- Unofficial third-party project with no affiliation with or endorsement from Doubao, ByteDance or their affiliates.
- For personal study, research and self-use only; do not use it to violate Doubao's terms of service or any law.
- Sign-in relies on the Cookie of your own account (`sessionid` is a sensitive credential). Never publish, commit or share it; account risk is yours.
- Provided "as is" under MIT, with no warranty of availability, accuracy or fitness, and no liability for any direct or indirect loss.

<a id="compliance"></a>

## Compliance

- **Account authorisation ≠ API authorisation**: being able to sign in to the web app does not mean you are licensed to call the translation endpoint at scale.
- **Personal use is not an automatic exemption**: even self-use must respect the platform's terms and limits.
- **No circumventing platform limits**: this project does not defeat CAPTCHAs, evade risk control or crack rate limits.
- **You need rights to the text**: do not submit other people's private data or sensitive copyrighted material.
- **Commercial or public services need a separate assessment**: before using it commercially or as a public service, complete your own compliance assessment and obtain authorisation.

Neither the disclaimer nor the MIT licence replaces platform authorisation.

---

<a id="quickstart"></a>

## Quick start

Four steps: deploy → set two variables → fill three values in the client → self-test with curl.

### 1 · Deploy

| Method | How |
| --- | --- |
| Local Wrangler (recommended) | `cd worker && npm ci && npm run build && npm run deploy` (needs Node 24) |
| Cloudflare dashboard / Workers Builds | Root directory = `worker`, Build command = `npm run build` |
| Paste in the console | Paste all of `worker/worker.js` into the Worker editor and save |

> The repo root is the magpie plugin package and the Worker is the `worker/` sub-package; when configuring on the Cloudflare side, make sure **Root directory = `worker`**, or `worker.js` will not be found.

### 2 · Set variables (only `API_KEY` if you only use Hy)

Worker → **Settings → Variables and Secrets**:

| Name | Value |
| --- | --- |
| `API_KEY` | A random string you generate, ≥ 16 chars, no whitespace |
| `DOUBAO_SESSION_ID` | The value of Doubao's `sessionid` (a full Cookie header or Cookie JSON also works) |

> Since v0.4.0 the variable is `DOUBAO_SESSION_ID` instead of `DOUBAO_COOKIE`. The Worker still reads the old name as a fallback; rename it in the dashboard, as the old name will be removed later.

<details>
<summary>Generating API_KEY and extracting the Cookie</summary>

```sh
openssl rand -hex 32                                   # macOS / Linux
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"   # Windows
```

Extract the Cookie: sign in at `https://www.doubao.com` → `F12` → **Network** → refresh → any request's **Request Headers** → `Cookie` → copy only the **value** after `sessionid` (without `sessionid=`).

> `sessionid` is HttpOnly, so `document.cookie` cannot read it; it is equivalent to your account password — never paste it anywhere public.

</details>

### 3 · Fill three values in the client

| Field | Value |
| --- | --- |
| Base URL | `https://<your-worker-domain>/v1` |
| API Key | The same as the Worker's `API_KEY` |
| Model | `doubao-ai-translation` (Doubao) or `hy-translation` (Tencent Hy, no sign-in) |

Use a plain-text template, e.g. `Translate to {{to}}:\n\n{{text}}`; streaming on or off both work.

### 4 · Self-test

```sh
curl -s "https://<your-worker-domain>/health"
# {"status":"ok","runtime":"cloudflare-workers"}

curl -s "https://<your-worker-domain>/v1/chat/completions" \
  -H "Authorization: Bearer <API_KEY>" -H "Content-Type: application/json" \
  -d '{"model":"doubao-ai-translation","messages":[{"role":"user","content":"Translate to Chinese:\nHello there."}]}'
```

`choices[0].message.content` should hold the Chinese translation; the `usage` token count is always `0` (the upstream returns no usage). Every response carries `x-request-id` — include it when asking for help.

---

<a id="config"></a>

## Configuration

| Variable | Required | Default | Notes |
| --- | --- | --- | --- |
| `API_KEY` | Yes | — | ≥ 16 chars, no whitespace; the client's Bearer token |
| `DOUBAO_SESSION_ID` | Doubao only | — | Contains `sessionid` (or `sessionid_ss`); value only. May be omitted when you only use Hy |
| `DOUBAO_DEFAULT_TARGET_LANG` | No | `zh` | Fallback when the request specifies no target language |
| `DOUBAO_DEFAULT_SCENE` | No | `2` | Upstream `scene` (1–6), overridable via `x-doubao-scene` |
| `DOUBAO_MAX_CONCURRENCY` | No | `4` | Batches run concurrently within a request (1–4); on `429`, drop to 2 or 1 |

A missing or invalid required variable returns `503 configuration_error`, and `message` names which one.

<details>
<summary>Plain variables vs Secrets</summary>

By default the Worker uses **plain variables**; `wrangler.jsonc` sets `"keep_vars": true`, so every deploy keeps the dashboard variables and a Cookie rotation is a one-field edit.

To switch to Secrets: `npx wrangler secret put API_KEY`, `npx wrangler secret put DOUBAO_SESSION_ID`, and add `"secrets": { "required": [...] }` back into `wrangler.jsonc`; otherwise the next `wrangler deploy` deletes both Secrets.

| | Plain variables | Secrets |
| --- | --- | --- |
| Readable in the dashboard | Yes, anyone with access sees them | No, only the name is shown |
| How to change | Edit in the dashboard | Rewrite with `wrangler secret put` |
| Best for | Solo maintenance, frequent Cookie rotation | Teams, smaller exposure surface |

> Do not mix the two: plain variables in the dashboard plus `secrets.required` in config makes the build fail with `The following required secrets have not been set`.

</details>

> Changing a variable in the dashboard **does not take effect immediately**: a Git-connected Worker first produces a new version, which you must promote to 100% of traffic on the Deployments page before retesting.

---

<a id="client"></a>

## Client setup

```python
from openai import OpenAI

client = OpenAI(base_url="https://<your-worker-domain>/v1", api_key="<API_KEY>")
resp = client.chat.completions.create(
    model="doubao-ai-translation",
    messages=[{"role": "user", "content": "Translate to Chinese:\nHello there."}],
)
print(resp.choices[0].message.content)
```

Subtitle clients must send the `x-doubao-context-mode` header themselves for `subtitle` / `subtitle-context`; the Worker **will not** guess from the content whether it is a page or subtitles.

---

<a id="modes"></a>

## Subtitle modes

The mode is chosen by the `x-doubao-context-mode` header; omitted means `default`.

| Mode | Value | Split | Use case |
| --- | --- | --- | --- |
| Per line | omitted / `default` | Each non-empty line is one unit | Full-page translation |
| Per cue | `subtitle` | Only a `%%` on its own line is a boundary; newlines inside a cue are kept | Client already groups by cue |
| Cue stitching | `subtitle-context` | As `subtitle`, but cues split mid-sentence are stitched into whole sentences first, then the translation is spread back over the original cue boundaries | Clients that split one sentence across several cues |

A whole subtitle batch goes to Doubao in one request (`raw_text` is itself an array); alignment is guaranteed by the upstream's returned `index`, **not** by the model echoing `%%` (requiring the model to repeat a separator failed 100% of the time on batches of 5+ in testing). The per-item limit is 10,000 chars; cues containing only whitespace are merged into the separator.

`subtitle-context` additionally does **sentence stitching**: the upstream has no prompt/context channel and does not treat adjacent array items as context, so a split sentence must be merged before translation. The Worker joins adjacent cues into one sentence (closing at sentence-ending punctuation or when 800 chars accumulate), sends it upstream, then splits the sentence translation back across the original cue lines in proportion to their source lengths — semantically complete, though under very fragmented cues it may break inside a phrase. This matches the magpie plugin.

---

<a id="api"></a>

## API reference

| Method & path | Auth | Notes |
| --- | --- | --- |
| `POST /v1/chat/completions` | Required | Translation entry (`Authorization: Bearer` or `x-api-key`), dispatching to Doubao or Hy by `model` |
| `GET /v1/models` | Required | OpenAI-format model list (3 Doubao models + `hy-translation`); `DOUBAO_SESSION_ID` not needed |
| `GET /health` | None | Health check |
| `OPTIONS ...` | None | Preflight, returns `204` |

Request body: `messages` (required; the last `user` message's `content` must be a string); `model` (default `doubao-ai-translation`; also `volcengine-translate`, `microsoft-translator`, `hy-translation`; the old `doubao-ai` is equivalent; anything else is `404 model_not_found`); `stream` (`true` returns SSE); `target_lang` (target language, highest priority); `tools` / `functions` / `reasoning` present → `400 unsupported_feature`.

Request headers: `x-doubao-target-lang` (lower priority than body `target_lang`), `x-doubao-scene` (1–6), `x-doubao-context-mode`.

**Two upstreams on one path**: when `model` is `hy-translation` the request goes to the Tencent Hy anonymous API, otherwise to Doubao. The Hy branch does not need `DOUBAO_SESSION_ID` but still needs `API_KEY`; its text limit is 40,000 chars (4 batches × 10,000), 10,000 per unit, concurrency 4; target languages use Hy's native 38 codes (including `zh-TR` traditional and `yue`), and an unsupported language returns `400 target_lang`. The token is cached per isolate, so the first request pays one extra anonymous sign-in round-trip.

**Target-language priority**: ① body `target_lang` → ② header `x-doubao-target-lang` → ③ a leading instruction in `user` (`Translate to Chinese:` / `翻译成中文：`, colon optional) → ④ a language name in `system` / `developer` → ⑤ `DOUBAO_DEFAULT_TARGET_LANG`. After the instruction is removed, empty body → `400 empty_translation_input`; conflicting `system` messages → `400 invalid_request`; unrecognisable language → `400 unsupported_target_language`.

> The body sent upstream is fixed as `{raw_text, target_lang, translate_service, scene, frontend_source}`, so prompts, glossaries, multi-turn, tools and reasoning parameters never apply; `system` / `developer` is used only to guess the language.

---

<a id="limits"></a>

## Limits & timeouts

| Item | Cap | On excess |
| --- | --- | --- |
| HTTP request body | 256 KiB (still holds 20,000 chars under `\uXXXX` escaping) | `413 request_too_large` |
| Total text | 20,000 chars | `413 request_too_large` |
| Single line / cue / context group | 10,000 chars | `413 request_too_large` |
| Non-empty translation units | 200 | `413 request_too_large` |
| Upstream batches | ≤ 4 batches (≤ 50 units and ≤ 10,000 chars each) | `413 request_too_large` |
| Total output | 256 KiB | `502 upstream_stream_error` |
| Per-batch / whole-request timeout | 45 s / 90 s | `504 upstream_timeout` |

For page translation, ~25 lines per batch is recommended. HTML, YAML and `text` wrapper templates are rejected (`400 unsupported_input`), but `<br>` or `a < b` in the body are not misjudged.

---

<a id="errors"></a>

## Errors & retries

| Status | `code` | Meaning |
| --- | --- | --- |
| `400` | `invalid_request` | Bad JSON, parameter or context mode |
| `400` | `unsupported_input` | Used an unsupported template such as HTML / YAML |
| `400` | `empty_translation_input` | No body left after stripping the instruction |
| `400` | `unsupported_feature` | Requested tools, reasoning or another unsupported capability |
| `400` | `unsupported_target_language` | Target language unrecognisable |
| `401` | `unauthorized` | API key missing or wrong |
| `405` | `method_not_allowed` | Non-POST request to `/v1/chat/completions` |
| `400` | `target_lang` | Hy: target language missing or not one of its 38 codes (the message lists them) |
| `400` | `upstream_rejected` | Hy: the upstream rejected the request |
| `400` | `content_filtered` | Hy: content filtered |
| `401` | `sign_in_expired` | Hy: anonymous token invalid and still refused after re-sign-in |
| `502` | `sign_in_failed` | Hy: anonymous sign-in failed (network or upstream 5xx) |
| `502` | `empty_translation` | Hy: upstream returned an empty translation |
| `502` | `upstream_error` / `upstream_bad_response` | Hy: error frame in the stream, or unparsable response |
| `429` | `upstream_rate_limited` | Hy: upstream rate limited |
| `404` | `model_not_found` / `not_found` | Model not in the list, or wrong path |
| `413` | `request_too_large` | Body, text, unit or batch limit exceeded |
| `429` | `upstream_rate_limit` | Doubao upstream 429 (with `Retry-After`) |
| `429` | `upstream_quota_exceeded` | Risk-control quota exhausted (upstream `710022002` / `710022013`) |
| `499` | `request_cancelled` | Client disconnected before the translation finished |
| `502` | `upstream_auth_error` | Doubao session expired (Cookie expired, upstream `710012001`) |
| `502` | `upstream_http_error` / `upstream_network_error` | Upstream HTTP or network failure |
| `502` | `upstream_incomplete_result` / `upstream_stream_error` | Upstream returned incomplete or malformed data |
| `503` | `configuration_error` | Required or optional variable invalid |
| `504` | `upstream_timeout` | Upstream timed out |

OpenAI error shape: `401` → `authentication_error`, other 4xx → `invalid_request_error`, `429` → `rate_limit_error`, 5xx → `api_error`; see `code` for the cause.

Retries: upstream `5xx` / network errors retry once (backoff `200–399 ms`); `429`, timeouts and client disconnects are not retried; `Retry-After` is passed through only as plain seconds or an HTTP-date.

`stream: true` returns standard `chat.completion.chunk`, in the order `delta{role,content}` → `delta{} + finish_reason:stop` → `[DONE]`; with `include_usage` one zero-token usage event is appended. The translation is fully generated before the first event (first-token latency equals a normal request).

---

<a id="security"></a>

## Security

| Item | Notes |
| --- | --- |
| Public repo | Never put a real Cookie or key in commits, issues or PRs; `.dev.vars*` is ignored |
| Plain variables = dashboard-visible | Anyone with account access can read the values |
| Cookie = account | A leaked `sessionid` lets someone impersonate your Doubao session |
| Key scope | Only affects this project; if leaked, rotate it and update every client |
| CORS is `*` | Any website can call it, but a key is still required — never embed the key in a frontend |

> An expired Cookie returns `502 upstream_auth_error`; fetch a fresh Cookie and overwrite `DOUBAO_SESSION_ID`.

---

<a id="local"></a>

## Local development

```sh
git clone https://github.com/LINKKDON/magpie-translate.git
cd magpie-translate/worker && npm ci
cp .dev.vars.example .dev.vars      # Windows PowerShell: Copy-Item
npm run dev                          # wrangler dev, which runs npm run build first
```

`npm run build` = `node scripts/build.mjs` (bundles `worker.js` from `../src`) + `node --check worker.js` (syntax) + `node test-hardening.mjs` (100 regression checks) + `node check-size.mjs` (≤ 45,000 bytes).

> `worker.js` is generated — **do not edit it by hand**. Change logic in the root `src/` and re-run `npm run build`; `npm run check` verifies in CI/locally that `worker.js` is in sync with the source. The regression suite covers language parsing and priority, CORS, `429`/`Retry-After`, `5xx` and network retries, timeouts and client cancellation, SSE integrity, batch concurrency, subtitle splitting and context modes, and the `400`/`413` boundaries.

> Simulation tests are no substitute for a real account and Cookie; after deploying, do one end-to-end acceptance run with a real client.

---

<a id="troubleshoot"></a>

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| `401 unauthorized` | Key does not match `API_KEY`, or has extra spaces / quotes |
| `503 configuration_error` | A variable is missing or out of range; check the response `message` |
| `404 model_not_found` | Model name not in the list (omit for `doubao-ai-translation`) |
| `400 unsupported_input` | Template is not plain text; use `Translate to {{to}}:\n\n{{text}}` |
| `502 upstream_auth_error` | Cookie expired; fetch a fresh Cookie and overwrite |
| `429 upstream_rate_limit` | Too many requests: lower `DOUBAO_MAX_CONCURRENCY` to 1–2, or back off per `Retry-After` |
| `413 request_too_large` | Too much at once: ~25 lines per batch for pages (hard cap 50 units/batch, 4 batches); cues/groups ≤ 10,000 chars |
| Subtitle lines out of context | The client did not send `x-doubao-context-mode`, or used `subtitle` instead of `subtitle-context` |
| Prompts / glossaries do nothing | The upstream takes only text and language; never supported |
| Dashboard change not live | The new version is not serving traffic; promote it to 100% on the Deployments page |

---

<a id="license"></a>

## License

- Current version `0.8.0`; full history in [CHANGELOG.md](CHANGELOG.md).
- The **Doubao translation kernel** is derived from [mu-zi-lee/magpie-doubao-translate](https://github.com/mu-zi-lee/magpie-doubao-translate); this repository refactors and maintains it. (Only the Doubao translation core comes from that project — the Worker shape is this repository's own.)
- The **Hy implementation** references [cdredfox/magpie-hy-translate](https://github.com/cdredfox/magpie-hy-translate) (MIT); attribution is in [NOTICE](../NOTICE).
- MIT License, see [LICENSE](LICENSE).

<div align="center">

<sub>Use only your own account — never hand your Cookie or key to anyone.</sub>

</div>
