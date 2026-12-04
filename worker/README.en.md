<div align="center">

# magpie-translate · Cloudflare Worker

**Doubao and Tencent Hy translation through OpenAI Chat Completions.**

[简体中文](README.md) · [English](README.en.md) · [项目中文说明](../README.md) · [Project English guide](../README.en.md)

</div>

---

## Features and endpoints

`worker/` is this repository's Cloudflare Worker deployment, sharing the translation core in root `src/`. It implements only plain-text translation through OpenAI `POST /v1/chat/completions`; Responses and Anthropic Messages are not implemented.

| Route | Purpose | Authentication |
| --- | --- | --- |
| `GET /health` | Worker process health status | None |
| `GET /v1/models` | Lists three Doubao models and `hy-translation` | API Key required |
| `POST /v1/chat/completions` | JSON or compatibility SSE translation | API Key required |
| `OPTIONS` | CORS preflight | None |

Doubao models are `doubao-ai-translation`, `volcengine-translate` and `microsoft-translator`; the default is `doubao-ai-translation`, and `doubao-ai` remains an alias. The Hy model is `hy-translation`; the legacy name `hy` is accepted. Hy uses an anonymous device identity, not a user account. A Doubao Cookie is unnecessary for a Hy-only deployment.

Offline language mappings cover 180 Read Frog labels (178 distinct codes); Hy has a table of 38 target-language codes. Mapping coverage is not a guarantee of upstream availability or quality for every language.

Only the last plain-text `user` message is translated. `system` / `developer` messages may be used to infer the target language; `target_lang` or `x-doubao-target-lang` can set it explicitly. Local code reassembles split text, line breaks and `%%` separators. `x-doubao-context-mode` accepts `default`, `subtitle` and `subtitle-context`; subtitle splitting and context stitching only apply to Doubao. The Hy path ignores this header and does not stitch subtitle-context sentences. `stream: true` returns compatibility SSE only after the complete translation is ready; it is not live token streaming. Usage is reported as 0.

The Worker validates a narrower set of unsupported request fields than the magpie plugin. It handles plain text only; tools, multimodal input, reasoning and structured generation are not translation features.

## Deploy

Requires Node.js 24 or newer and npm. Run these commands from the repository root to enter the Worker directory, install dependencies, configure secrets, and deploy:

```sh
cd worker
npm ci

# Client Bearer key: at least 16 characters, no whitespace
npx wrangler secret put API_KEY

# Configure a personal Doubao Cookie only if using Doubao; Hy-only use needs none
npx wrangler secret put DOUBAO_SESSION_ID

npm run build
npm run deploy
```

For local development, put variables in `.dev.vars` (do not commit it), or copy `.dev.vars.example` and uncomment the values you need. Start the local server with:

```sh
npm run dev
```

`API_KEY` is required for `/v1/chat/completions` and `/v1/models`. Clients may send `Authorization: Bearer <API_KEY>` or `x-api-key`; Bearer takes precedence when both are present. A missing or malformed API key configuration returns a configuration error; a mismatched client key returns 401.

`DOUBAO_SESSION_ID` accepts a `sessionid` value, full Cookie header or browser-exported Cookie JSON; only `sessionid` or `sessionid_ss` is needed. The legacy `DOUBAO_COOKIE` variable remains a fallback. See [`wrangler.jsonc`](wrangler.jsonc) for Cloudflare configuration. Store deployment credentials as encrypted secrets, not in checked-in configuration files.

## Configuration variables

| Variable | Required | Default / purpose |
| --- | --- | --- |
| `API_KEY` | Yes | Client authentication key; at least 16 characters, no whitespace |
| `DOUBAO_SESSION_ID` | Doubao only | Doubao Cookie; `DOUBAO_COOKIE` remains a compatibility fallback |
| `DOUBAO_DEFAULT_TARGET_LANG` | No | `zh`, Doubao fallback target language |
| `DOUBAO_DEFAULT_SCENE` | No | `2`, Doubao scene, range 1–6 |
| `DOUBAO_MAX_CONCURRENCY` | No | `4`, Doubao batch concurrency, range 1–4 |
| `HY_DEFAULT_TARGET_LANG` | No | Hy fallback target language is `zh`; it does not inherit the Doubao language variable |

`x-doubao-scene` sets the request's Doubao scene, otherwise `DOUBAO_DEFAULT_SCENE` applies; the Worker does not read `doubao_scene` from the request body. A missing or invalid `API_KEY`, or a missing Doubao Cookie, returns `503 configuration_error`; an invalid fallback target language returns `400` when that fallback is selected. Hy target-language resolution prioritizes an explicit request value, then language hints/context, then `HY_DEFAULT_TARGET_LANG` or `zh`. An unsupported explicit Hy language returns `400` with supported codes.

## Example request

```sh
curl "$WORKER_URL/v1/chat/completions" \
  -H "Authorization: Bearer $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"model":"hy-translation","target_lang":"zh","messages":[{"role":"user","content":"Hello world."}],"stream":false}'
```

Set the model to `doubao-ai-translation` to use Doubao (a configured Cookie is required). In an OpenAI-compatible client, use `https://<worker-host>/v1` as the Base URL and the value of `API_KEY` as the client key.

## Request limits

Character counts use JavaScript string length (UTF-16 code units); the HTTP body limit is measured in bytes. The 256 KiB Worker body cap leaves room for a 20,000-character input and its JSON envelope, while the following text, unit and batch limits still apply.

| Limit | Doubao | Hy |
| --- | ---: | ---: |
| HTTP request body | 256 KiB | 256 KiB |
| Total text | 20,000 chars | 40,000 chars |
| Single translation unit | 10,000 chars | 10,000 chars |
| Translation units | Up to 200 | Up to 200 (4 batches of at most 50) |
| Upstream batches | Up to 4; ≤ 50 units and ≤ 10,000 chars per batch | Up to 4; ≤ 50 units and ≤ 10,000 chars per batch |
| Raw bytes per upstream response | 512 KiB | 512 KiB |
| Final translated text (UTF-8) | 256 KiB | 256 KiB |

Requests exceeding body, text, unit or batch limits return `413 request_too_large`. Hy sends one translation unit per upstream call; the local reassembly preserves subtitle `%%` markers and blank lines, but Hy does not stitch adjacent subtitle sentences before sending them upstream. Doubao `subtitle-context` uses an 800-character stitching threshold.

Worker translation calls have a 45-second per-call timeout and a 90-second total timeout; Hy anonymous login has a separate 10-second timeout. The environment variable controls Doubao batch concurrency; Hy unit concurrency is fixed at 4. `/health` only checks the Worker process, not upstream availability.

## Errors and retries

Errors use an OpenAI-style JSON envelope with `error.code`; Worker responses include `x-request-id`. Common HTTP statuses: `400` invalid request, language or unsupported feature; `401` invalid API Key; `404` unknown path/model; `405` unsupported method; `413` request too large; `429` upstream rate limit; `499` request cancelled; `502` upstream failure; `503` Worker configuration error; `504` request timeout.

Network failures and upstream 5xx responses are retried at most once. On Hy 401/403, the Worker obtains a fresh anonymous login and retries once; 429 is not retried. Worker responses include CORS headers; preflight permits `authorization`, `content-type`, `x-api-key`, `x-doubao-target-lang`, `x-doubao-scene` and `x-doubao-context-mode`, and exposes `retry-after` and `x-request-id`.

## Development, tests and generated bundle

```sh
# From repository root: plugin unit/integration tests
npm test

# From worker/: build and run Worker regression tests
cd worker
npm run build

# Run regressions alone, or verify the generated bundle matches source exactly
npm test
npm run check
```

`worker/worker.js` is generated: `worker/scripts/build.mjs` bundles `worker/src/worker-entry.mjs` and the shared root `src/` into one ES module. Do not edit the generated file by hand; rebuild after changing shared source. `npm run build` generates the bundle, runs a Node syntax check, executes `test-hardening.mjs` regressions and checks bundle size. `npm run check` is read-only and verifies the generated bundle against current source. `npm run dev` starts Wrangler's local development server.

## Credits and license

- The Doubao translation kernel is derived from [mu-zi-lee/magpie-doubao-translate](https://github.com/mu-zi-lee/magpie-doubao-translate); this repository implements the Worker form.
- Plugin protocol ecosystem reference: [yetone/magpie](https://github.com/yetone/magpie).
- Hy implementation reference: [cdredfox/magpie-hy-translate](https://github.com/cdredfox/magpie-hy-translate); see root [NOTICE](../NOTICE).

Released under the root [MIT license](../LICENSE).
