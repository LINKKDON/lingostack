<div align="center">

<img src="./assets/icon.svg" width="96" height="96" alt="magpie-translate">

# magpie-translate

**Doubao web + Tencent Hunyuan (Hy) translation. One kernel, two shapes.**

Install it into [magpie](https://github.com/yetone/magpie), or deploy it as an OpenAI-compatible endpoint on Cloudflare Workers.

[![Node.js](https://img.shields.io/badge/Node.js-24-339933?style=flat-square&logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![Tests](https://img.shields.io/badge/tests-223%20passing-2EA44F?style=flat-square)](#development--testing)
[![CI](https://github.com/LINKKDON/magpie-translate/actions/workflows/ci.yml/badge.svg)](https://github.com/LINKKDON/magpie-translate/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/license-MIT-blue?style=flat-square)](./LICENSE)

[English](README.en.md) · [简体中文](README.md) · [Quick start](#quick-start) · [Providers](#providers) · [How it works](#how-it-works) · [FAQ](#faq) · [Credits](#credits--license)

</div>

---

## What this is

Two **web-app internal translation endpoints** wrapped in a single OpenAI-compatible `POST /v1/chat/completions`:

| Provider | provider id | Models | Credential |
| --- | --- | --- | --- |
| **Doubao** | `doubao-translation` | `doubao-ai-translation` and two siblings | Cookie from your own account |
| **Tencent Hunyuan Hy** | `txhy-translate` | `hy-translation` | Anonymous `deviceId`, **no account** |

One `src/` kernel produces both shapes: the repository root is a **magpie plugin** (nothing to deploy), and `worker/` is a **Cloudflare Worker** (one public endpoint). Protocol parsing, unit splitting and re-assembly, language normalisation and error semantics are shared; only authentication and the deployment boundary differ.

### Design principles

| Principle | Meaning |
| --- | --- |
| One kernel | Both shapes share the protocol layer and the splitting logic; every behavioural difference is documented and tested |
| Zero runtime dependencies | `src/` imports only relative modules and `node:` built-ins |
| Never guess, never silently fall back | An unknown language is a 400 that lists the options; a wrong model is a 404 — nothing is replaced behind your back |
| Explainable failures | Every error carries a stable `code` so the host can decide whether to retry or prompt for sign-in |

> **Not a general-purpose LLM gateway.** Plain-text translation only: prompts, glossaries, tool calls and structured output are all rejected. This is not an official project and has no affiliation with or endorsement from Doubao, ByteDance or Tencent.

---

## Features

- **Two providers, one package** — the `default` export is Doubao; the named export `HyTranslatePlugin` is Hy. magpie registers each by function reference, so the model list shows two independent entries.
- **Translation without an account** — Hy signs in anonymously (`deviceId → userId + token`) and renews the token 60 seconds before it expires.
- **Subtitle stitching** — `subtitle-context` mode reassembles cues that were split mid-sentence into whole sentences, translates those, then spreads the result back over the original cue boundaries.
- **Faithful re-assembly** — blank lines, `%%`, CRLF, leading/trailing whitespace and unit order are all preserved; completion order never moves a result.
- **One protocol, done properly** — only OpenAI Chat Completions. magpie, Read Frog, Cherry Studio and the Worker all use it; requests and responses are adapted both ways, streaming and non-streaming alike.
- **Two deployments** — the plugin needs nothing; the Worker is one `wrangler deploy`, with `API_KEY` auth and CORS.
- **Observable errors** — one error envelope, stable `code`s, and an `X-Magpie-Sign-In` hint.

---

## Quick start

### As a plugin

Prerequisite: magpie installed. Doubao needs an account signed in at <https://www.doubao.com>; Hy does not.

**1. Install** — magpie → Settings → Plugins → add plugin:

```text
github:LINKKDON/magpie-translate
```

Pin a version by appending `#` plus a commit SHA or tag (the part after `#` is a git ref, not a subdirectory):

```text
github:LINKKDON/magpie-translate#v0.8.0
```

**2. Sign in** — for Doubao choose **Import Doubao Cookie** and paste `sessionid`; for Hy just press Enter in the dialog.

**3. Pick a model** — choose `doubao-ai-translation` or `hy-translation` in the model picker, then translate a selection, a full page or subtitles.

> For instant local iteration: `git clone`, then point magpie at the repo root with a `file://` URL, e.g. `file:///home/you/magpie-translate`.

### As a Worker

```bash
cd worker
npm install
npx wrangler secret put API_KEY            # Bearer token your clients send; choose it yourself
npx wrangler secret put DOUBAO_SESSION_ID  # optional: skip it if you only use Hy
node scripts/build.mjs
npx wrangler deploy
```

Once deployed, `/v1/chat/completions` dispatches on `model` and `/v1/models` lists every model. See [worker/README.en.md](./worker/README.en.md) for variables, routing and limits.

---

## How it works

```text
host / client
   │  POST /v1/chat/completions   { model, messages, stream }
   ▼
protocol adapter  src/protocols.mjs
   │  take the last user message → strip a "translate to X" instruction → target language
   ▼
splitting  src/units.mjs
   │  split into units by mode → batch (≤ 50 units and ≤ 10,000 chars, at most 4 batches)
   ▼
upstream dispatch
   ├─ Doubao  src/doubao.mjs       Cookie → extension protocol → accumulate SSE
   └─ Hy      src/hy/plugin.mjs    anonymous token → per-unit concurrency → accumulate SSE
   ▼
re-assembly src/units.mjs  →  rendering src/protocols.mjs  →  host
```

Three hard constraints:

1. **Plain text only** — `tools`, `response_format`, `n>1` and friends are a 400, not a best effort.
2. **Only the last user message is translated** — earlier messages are used solely to infer the target language.
3. **Streaming is protocol-compatible faux-streaming** — the full translation is emitted once the upstream finishes, and `usage` is always 0.

---

## Providers

The package exports two plugin functions; magpie registers each by function reference:

| provider | Models | Credential | Notes |
| --- | --- | --- | --- |
| `doubao-translation` | `doubao-ai-translation` and two siblings | Doubao Cookie | Best quality; supports subtitle stitching and the full option set |
| `txhy-translate` | `hy-translation` | Anonymous `deviceId` | Hunyuan translation, **no account**, ≤ 10,000 chars per segment |

The two providers are independent entries with independent registration and runtime state, but they live in one module and therefore share **one failure domain** — if either throws while registering, the whole package is recorded as failed to load. So neither throws during construction; invalid configuration is always deferred to request time.

If you also install [cdredfox/magpie-hy-translate](https://github.com/cdredfox/magpie-hy-translate), both declare the same provider id: magpie's `prefer` mechanism decides which one wins, and the GUI asks you to choose.

### Models

| Model | Provider | Notes |
| --- | --- | --- |
| `doubao-ai-translation` | Doubao | Default; Doubao AI translation, best quality |
| `volcengine-translate` | Doubao | Volcengine machine translation |
| `microsoft-translator` | Doubao | Microsoft Translator |
| `hy-translation` | Tencent Hy | Anonymous Hunyuan translation, ≤ 10,000 chars per segment |

- The three Doubao ids are case-insensitive; the old id `doubao-ai` and the old spelling `Doubao-AI-Translation` still work.
- Hy accepts a provider-prefixed form (`txhy-translate/hy-translation`), and the old id `hy` still works, so a host caching an old model list does not hit a 404.
- A wrong name returns `404 model_not_found` listing the valid options; the response `model` echoes the request id, so the host never thinks the model was swapped.

---

## Sign-in

### Doubao

Sign-in is **Import Doubao Cookie** — no browser popup, no API key.

1. Sign in at <https://www.doubao.com> in a browser, then `F12` → Application → Cookies → `https://www.doubao.com`.
2. Copy the **value** of the `sessionid` row (without `sessionid=`; a full Cookie header or a browser-exported Cookie JSON also works).
3. magpie → Settings → Plugins → Doubao Translation → Sign in → paste.

Only `sessionid` (or `sessionid_ss`) is required; other cookies are optional. The plugin trims whitespace, adds `sessionid=` when needed, validates the session against the account-info endpoint and **reads the account name automatically**. The cookie is held only by the magpie host and read through `getAuth()`; it is never written into an `Authorization` header. When it expires the response carries `X-Magpie-Sign-In: expired`.

### Tencent Hy

Press **Enter** in the dialog that appears after clicking sign-in. The plugin asks `login/anon` for an anonymous identity (`deviceId → userId + token`); the token is renewed automatically 60 seconds before expiry. No phone number, email or account is needed. The identity is cached per instance and re-acquired once on 401/403.

---

## Subtitle translation

Each subtitle line (cue) is a **display** unit, not a language unit. One sentence is often split across several cues:

```text
I told him that
%%
we should leave before
%%
the storm hits.
```

Sending each cue on its own drops the subject or the object, and you get disconnected fragments — "I told him" / "we should leave before" / "when the storm hits." That is a limit of the upstream endpoint itself: it accepts an array of strings to translate, with no context or prompt channel.

The plugin uses the `x-doubao-context-mode` request header to choose the split:

| Mode | Behaviour |
| --- | --- |
| `default` | Each non-empty line is its own unit — good for full pages and selections |
| `subtitle` | Only a `%%` **on its own line** is a boundary; newlines inside a cue are kept; translate cue by cue |
| `subtitle-context` | As above, but sentences split mid-way are **re-stitched** at sentence-ending punctuation, translated whole, then spread back over the original cue boundaries |

Stitching makes two trade-offs:

- The translation must spread back over the cue count: first align by newline, and if that fails, split proportionally to source-cue length, preferring whitespace boundaries. Individual cues may break slightly differently from the source.
- `maxChars` (default 800) forces a break once the accumulated length hits the cap, so a long cue without a full stop cannot swallow the whole passage.

The best result still comes from **one cue = one complete sentence** — then the stitching layer has nothing to do and alignment is exact.

> Hy has no stitching layer: the upstream takes one segment at a time, so the plugin translates segments concurrently (default 4) and treats `%%` purely as a local separator.

---

## Plugin options

magpie → Plugins → the Options JSON editor on the installed plugin's row.

### Doubao

```json
{
  "targetLang": "zh",
  "scene": 2,
  "maxConcurrency": 4,
  "requestTimeoutMs": 45000,
  "totalTimeoutMs": 180000,
  "authTimeoutMs": 10000,
  "maxRetries": 1
}
```

| Key | Default | Notes |
| --- | --- | --- |
| `targetLang` | `"zh"` | Fallback when the target language cannot be detected |
| `scene` | `2` | Upstream `scene` (1–6) |
| `maxConcurrency` | `4` | Concurrency cap, 1–4; the cap comes from "at most 4 batches", so larger values fall back to 4 |
| `requestTimeoutMs` | `45000` | Per-batch upstream timeout |
| `totalTimeoutMs` | `180000` | Whole-request timeout |
| `authTimeoutMs` | `10000` | Sign-in validation timeout |
| `maxRetries` | `1` | Retries on 5xx / network errors |

### Tencent Hy

Both providers share one package-level options object (magpie isolates only boolean switches per provider), so Hy's numeric options carry a `hy` prefix and never collide:

| Key | Default | Notes |
| --- | --- | --- |
| `hyMaxConcurrency` | `4` | Hy per-unit concurrency, 1–16; the upstream has no batch API, so concurrency is the only lever for speed |
| `hyRequestTimeoutMs` | `60000` | Hy per-segment upstream timeout |
| `hyTotalTimeoutMs` | `300000` | Hy whole-request timeout |
| `hyTargetLang` | `"zh"` | Hy fallback language; plain `targetLang` also works, since both defaults are the same |

When the `hy*` keys are absent, Hy uses its own defaults (concurrency is also 4) and inherits none of Doubao's numbers. Network errors and upstream 5xx are retried once; 401/403 triggers one re-sign-in; 429 and 400 are never retried.

---

## The Worker shape

`worker/` is a self-contained Cloudflare Worker package:

- `/v1/chat/completions` dispatches on `model`: `hy-translation` goes to Hy, the other three go to Doubao;
- `/v1/models` lists all four models at once;
- authentication is a single self-chosen `API_KEY` (`Authorization: Bearer`);
- Doubao additionally needs the `DOUBAO_SESSION_ID` variable; Hy signs in anonymously and reuses the identity per isolate.

| Item | Worker | Plugin |
| --- | --- | --- |
| HTTP request body | 256 KiB | 2 MiB |
| Text per request | 40,000 chars (Hy) / 20,000 chars (Doubao) | 20,000 chars (Doubao) / 40,000 chars (Hy) |
| Single translation unit | 10,000 chars | 10,000 chars |
| Concurrency | 4 | 4 (configurable) |
| Retries | 1 | 1 (configurable) |

`worker/worker.js` is generated by bundling `src/` — **do not edit it by hand**; re-run `node scripts/build.mjs` after changing the source. See [worker/README.en.md](./worker/README.en.md) for deployment and variables.

---

## Limits

| Item | Cap |
| --- | --- |
| HTTP request body | 2 MiB |
| Total text per request | 20,000 chars |
| Single translation unit | 10,000 chars |
| Translation units per request | 200 |
| Per batch | 50 units and ≤ 10,000 chars |

Exceeding a limit returns `413 request_too_large`.

Hy follows its own upstream limits: a single unit must be ≤ 10,000 chars, and anything longer is a 413 (the upstream will not split for you, and a hard cut can break a sentence), so split by paragraph; at most 40,000 chars and 4 batches per request.

---

## Error codes

| Status | `code` | Meaning |
| --- | --- | --- |
| 400 | `invalid_request` | Malformed request (unknown path, bad JSON, bad header) |
| 400 | `unsupported_input` | Input is not plain text |
| 400 | `empty_translation_input` | Nothing to translate |
| 400 | `unsupported_feature` | Used an unsupported field (tools / reasoning / n>1 / response_format) |
| 400 | `unsupported_target_language` | Unrecognised language code |
| 401 | `cookie_missing` | Not signed in yet (with `X-Magpie-Sign-In: expired`) |
| 401 | `cookie_invalid` | Cookie format is wrong (missing `sessionid` / `sessionid_ss`) |
| 401 | `upstream_auth_error` | Doubao session expired |
| 404 | `model_not_found` | Model name is not one of the options |
| 413 | `request_too_large` | Limit exceeded |
| 429 | `upstream_rate_limit` | Doubao rate limit; `Retry-After` is passed through |
| 429 | `upstream_quota_exceeded` | Account or anonymous session hit Doubao's quota/risk control |
| 499 | `request_cancelled` | Client disconnected (`error.type` is also `request_cancelled`) |
| 502 | `upstream_http_error` / `upstream_network_error` / `upstream_incomplete_result` / `upstream_stream_error` | Upstream failure |
| 503 | `configuration_error` | Plugin misconfiguration |
| 504 | `upstream_timeout` | Upstream timed out |

<details>
<summary><b>Tencent Hy has its own set (identical in both shapes)</b></summary>

| Status | `code` | Meaning |
| --- | --- | --- |
| 400 | `target_lang` | Target language missing or not one of Hy's 38 codes (the message lists them all) |
| 400 | `upstream_rejected` | Hy rejected the request |
| 400 | `content_filtered` | Hy refused to translate the content |
| 401 | `sign_in_expired` | Anonymous token invalid and still refused after re-sign-in (with `X-Magpie-Sign-In: expired`) |
| 502 | `sign_in_failed` | Anonymous sign-in failed (network or upstream 5xx) |
| 502 | `empty_translation` | Upstream returned an empty translation |
| 502 | `upstream_error` | An error frame appeared in the stream |
| 502 | `upstream_bad_response` | Response could not be parsed |
| 429 | `upstream_rate_limited` | Hy rate limited |
| 504 | `upstream_timeout` | Hy upstream timed out |

</details>

---

## Impersonation and stability

The Doubao endpoint is the internal translation API used by its **official browser extension** (v1.38.0); it is not a public API. To reduce the chance of being flagged, the plugin mirrors the extension client at the transport layer:

- Every upstream request carries the extension's fixed query parameters (`aid=586864`, `device_platform=web`, `version=1.38.0`, `version_code=20800`, `tea_uuid`, `web_tab_id`, etc., with `tea_uuid` / `web_tab_id` **regenerated on every request**) and a full set of browser headers (Chrome UA, `Origin`, `Referer: https://www.doubao.com/`, `Accept: text/event-stream`, `sec-fetch-*`, `agw-js-conv: str`). Nothing goes out bare as `User-Agent: node`.
- Upstream calls run at `maxConcurrency` (default `4`) for throughput; lower it if you hit rate limits.

On the Hy side the plugin sends a fixed `x-source: pc_plugin` and a desktop browser UA, and the identity is an anonymous `deviceId`.

Heavy use, an abnormal account or a flagged egress IP can still trigger a manual check — keep the rate reasonable.

---

## Known limitations

- Plain text only; custom prompts, glossaries, multi-turn context, tool calls and structured output do not apply.
- No image or audio input.
- Only the last user message is translated; earlier messages only help infer the target language.
- Streaming is protocol-compatible faux-streaming (the full translation is emitted once ready).
- `usage` is always 0 (the translation endpoints do not return token counts).
- The two shapes differ in request-body ceiling and field-validation breadth; see the table under [The Worker shape](#the-worker-shape).

---

## Project layout

```text
magpie-translate/
├── src/                     # shared kernel (plugin and Worker both use it)
│   ├── index.mjs            # Doubao provider: config / auth / provider hook
│   ├── doubao.mjs           # Doubao upstream: extension protocol, three engines, Cookie, retries
│   ├── protocols.mjs        # OpenAI Chat Completions adapter
│   ├── units.mjs            # split, re-assemble, stitch, batch
│   ├── lang.mjs             # language normalisation, instruction parsing
│   ├── errors.mjs           # error types and status codes
│   ├── limits.mjs           # single source of truth for every numeric limit and the model table
│   ├── plugin-kit.mjs       # plugin skeleton shared by both providers
│   └── hy/                  # Tencent Hy provider
│       ├── plugin.mjs       # config / auth / provider hook
│       ├── upstream.mjs     # anonymous sign-in, SSE, single-segment translation
│       └── langs.mjs        # language tags → Hy's 38 codes
├── worker/                  # Cloudflare Worker (separate package)
│   ├── src/worker-entry.mjs # auth, dispatch, CORS, /v1/models
│   ├── worker.js            # esbuild output, do not edit
│   ├── scripts/             # build and size checks
│   └── test-hardening.mjs   # Worker regression suite
├── test/                    # plugin tests (node:test)
├── docs/ANALYSIS.md         # review: optimisations / simplifications / maintainability
├── CONTRACT.md              # module interface contracts
└── NOTICE                   # third-party attributions
```

| Module | Responsibility |
| --- | --- |
| `src/index.mjs` | Plugin entry: Doubao config / auth / provider hook and request dispatch |
| `src/lang.mjs` | Language normalisation, instruction parsing, target-language fallback |
| `src/units.mjs` | `%%` split and re-assembly, three context modes, sentence stitching, batching |
| `src/doubao.mjs` | Doubao upstream requests (extension-protocol impersonation), three engines, Cookie validation, account info, retries and error semantics |
| `src/hy/upstream.mjs` | Hy anonymous sign-in, SSE parsing, single-segment translation and error mapping |
| `src/hy/langs.mjs` | Plugin language tags → Hy's 38 upstream codes |
| `src/hy/plugin.mjs` | Hy provider: config / auth / provider hook |
| `src/protocols.mjs` | Single-protocol OpenAI Chat Completions adaptation and rendering |
| `src/limits.mjs` | Single source of truth for body, character, unit, batch and concurrency limits |
| `src/plugin-kit.mjs` | Shared option parsing, loader gate, failure responses and client cache for both providers |
| `src/errors.mjs` | Unified error types and status mapping |
| `worker/src/worker-entry.mjs` | Worker shell: auth, dispatch by model, CORS, `/v1/models` |

---

## Development & testing

```bash
# Syntax check (--check takes one file at a time, so cover src/hy/ too)
find src -name '*.mjs' -print0 | xargs -0 -n1 node --check

# Plugin tests (the glob is required; passing a directory on Node 24 is MODULE_NOT_FOUND)
node --test test/*.test.mjs

# Worker: build, regression, size
cd worker && node scripts/build.mjs && node test-hardening.mjs && node check-size.mjs
```

- Zero runtime dependencies: `src/` imports only `./xxx.mjs` and `node:` built-ins.
- The 180-language sweep uses `test/fixtures/rf_langs.json` and runs offline. Those 180 entries are **language tags** (`englishName` / ISO code) from Read Frog; after de-duplication they land on 178 codes in `KNOWN_LANGS` (e.g. `zh-TW` and `zh-Hant` share one code), so "180/180" means every tag is covered — not 180 distinct language codes.
- CI (`.github/workflows/ci.yml`) runs the plugin tests on every push / PR and verifies that `worker.js` is in sync with `src/`.
- See [CONTRACT.md](./CONTRACT.md) for module interfaces.

---

## FAQ

<details>
<summary><b>Why does Hy need no sign-in?</b></summary>

The upstream offers an anonymous sign-in endpoint; the plugin trades a random `deviceId` for a short-lived `token` and renews it automatically. It is still an anonymous session, with quota and rate controlled by the upstream.

</details>

<details>
<summary><b>Why does <code>hy-translation</code> sometimes 404?</b></summary>

The host cached an old model list (the pre-rename `hy`). The plugin already accepts the old id; if it still errors, click "re-fetch models" in the provider settings.

</details>

<details>
<summary><b>Can it translate a whole book?</b></summary>

No. Text per request is capped at 20,000 chars (Doubao) / 40,000 chars (Hy), with at most 200 units; split long text into batches and mind the upstream rate limits.

</details>

<details>
<summary><b>Is streaming really character by character?</b></summary>

No. Once the upstream returns the full translation, the plugin emits it at once in the protocol's format; the client sees standard SSE framing.

</details>

<details>
<summary><b>Can I use both shapes at the same time?</b></summary>

Yes — they are independent. The plugin reads magpie's `getAuth()`; the Worker reads its own environment variables.

</details>

---

## Credits & license

This project stands on the shoulders of others:

- The **Doubao translation kernel** is derived from [mu-zi-lee/magpie-doubao-translate](https://github.com/mu-zi-lee/magpie-doubao-translate); this repository refactors, extends and maintains it. (Only the Doubao translation core comes from that project — the Worker shape is this repository's own.)
- **Protocol adaptation and the plugin contract** reference [yetone/magpie](https://github.com/yetone/magpie).
- The **Hy implementation** references [cdredfox/magpie-hy-translate](https://github.com/cdredfox/magpie-hy-translate) (MIT); attribution is in [NOTICE](./NOTICE).

Released under the [MIT license](./LICENSE).

---

<details>
<summary><b>Disclaimer</b></summary>

- This is an unofficial third-party project with no affiliation with or endorsement from Doubao, ByteDance, Tencent or their affiliates.
- For personal study, research and self-use only; do not use it to violate a platform's terms of service or any law.
- Sign-in relies on the Cookie of your own account (`sessionid` is a sensitive credential). Never publish, commit or share it; account risk is yours.
- **Account authorisation ≠ API authorisation**: being able to sign in to the web app does not mean you are licensed to call the translation endpoint at scale. For commercial or public services, do your own compliance assessment.
- Provided "as is" under MIT, with no warranty of availability, accuracy or fitness, and no liability for any direct or indirect loss.

</details>

<div align="center">
<sub>Use only your own account — never hand your Cookie to anyone.</sub>
</div>
