<div align="center">

# 译栈 · LingoStack · Cloudflare Worker

*One stack, languages connected.*

**Doubao and Tencent Hy translation through OpenAI Chat Completions.**

[简体中文](README.md) · [English](README.en.md) · [项目中文说明](../README.md) · [Project English guide](../README.en.md)

</div>

---

## Navigation

[Features and choices](#features-and-endpoints) · [Deploy](#deploy) · [Configuration and upgrades](#deployment-configuration-and-upgrade-cutover) · [Configuration](#configuration-variables) · [Requests](#example-request) · [Limits](#request-limits) · [Troubleshooting](#errors-and-retries) · [Development](#development-tests-and-generated-bundle) · [Disclaimer](#disclaimer-summary)

Full guides: [API and configuration](../docs/API.en.md) · [Deployment and operations](../docs/OPERATIONS.en.md) · [Architecture and development](../docs/DEVELOPMENT.en.md).

## Features and endpoints

`worker/` is this repository's Cloudflare Worker deployment, sharing the translation core in root `src/`. It implements only plain-text translation through OpenAI `POST /v1/chat/completions`; Responses and Anthropic Messages are not implemented.

Use this form when an OpenAI-compatible client needs a separate HTTP endpoint. For magpie-only use, consider the [root plugin instructions](../README.en.md#magpie-plugin): the host manages sign-in without an extra Worker deployment. A Worker is not a general chat model or a substitute for upstream permission.

| Route | Purpose | Authentication |
| --- | --- | --- |
| `GET /health` | Worker process health status | None |
| `GET /v1/models` | Lists three Doubao models and `hy-translation` | API Key required |
| `POST /v1/chat/completions` | JSON or compatibility SSE translation | API Key required |
| `OPTIONS` | CORS preflight | None |

Doubao models are `doubao-translation`, `volcengine-translate` and `microsoft-translator`; the default is **Doubao Translation** (`doubao-translation`), and `doubao-ai` remains an alias. The Hy model is `hy-translation`; the legacy name `hy` is accepted. Hy uses an anonymous device identity, not a user account. A Doubao Cookie is unnecessary for a Hy-only deployment.

Offline language mappings cover 180 Read Frog labels (178 distinct codes); Hy has a table of 38 target-language codes. Mapping coverage is not a guarantee of upstream availability or quality for every language.

Only the last plain-text `user` message is translated. `system` / `developer` messages may be used to infer the target language; `target_lang` or `x-doubao-target-lang` can set it explicitly. Local code reconstructs unit boundaries and standalone `%%` separators. In `default` mode, blank lines and inter-line breaks also stay local; in-cue subtitle line breaks are sent upstream and their fidelity in the translation depends on the upstream response. `x-doubao-context-mode` accepts `default`, `subtitle` and `subtitle-context`; subtitle splitting and context stitching only apply to Doubao. The Hy path ignores this header and does not stitch subtitle-context sentences. `stream: true` returns compatibility SSE only after the complete translation is ready; it is not live token streaming. Usage is reported as 0.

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

## Deployment configuration and upgrade cutover

The 译栈 · LingoStack Worker package is `lingostack-worker`, and `name` in [`wrangler.jsonc`](wrangler.jsonc) is `lingostack`. Wrangler uses the configured `name` to locate the deployment target. Before upgrading an existing service, confirm that this value matches the intended Worker.

If the configured `name` differs from the existing service, treat it as a separate deployment target, not an automatic configuration copy or deletion of the existing service. With `workers.dev` enabled, the URL for `lingostack` is `https://lingostack.<subdomain>.workers.dev`. See the [official Cloudflare workers.dev documentation](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/) for URL rules.

1. Keep the existing Worker and client configuration. Record the current URL, Secret names, vars, routes, custom domains and other bindings; do not commit plaintext credentials when backing up configuration.
2. Set required Secrets (such as `API_KEY` and `DOUBAO_SESSION_ID`) and vars separately for a separate deployment target, and verify routes, custom domains and other bindings individually. Changing the local `name` does not copy Secrets or other live settings. Plan route and domain cutovers separately.
3. Test authentication, `/v1/models`, actual translation and client compatibility on the target URL before switching client Base URLs or routes, and verify the model IDs and credential variables used by clients.
4. Monitor errors, rate limits and costs after cutover. Retain rollback settings and the original service; decide when to retire it only after verifying that the target service is stable.

Changing repository configuration itself does not deploy, move live settings or delete services.

## Configuration variables

| Variable | Required | Default / purpose |
| --- | --- | --- |
| `API_KEY` | Yes | Client authentication key; at least 16 characters, no whitespace |
| `DOUBAO_SESSION_ID` | Doubao only | Doubao Cookie; `DOUBAO_COOKIE` remains a compatibility fallback |
| `DOUBAO_DEFAULT_TARGET_LANG` | No | `zh`, Doubao fallback target language |
| `DOUBAO_DEFAULT_SCENE` | No | `2`, Doubao scene, range 1–6 |
| `DOUBAO_MAX_CONCURRENCY` | No | `4`, Doubao batch concurrency, range 1–4 |
| `HY_MAX_CONCURRENCY` | No | `6`, Hy unit concurrency, range 1–6 |
| `HY_DEFAULT_TARGET_LANG` | No | Hy fallback target language is `zh`; it does not inherit the Doubao language variable |

`x-doubao-scene` sets the request's Doubao scene, otherwise `DOUBAO_DEFAULT_SCENE` applies; the Worker does not read `doubao_scene` from the request body. A missing or invalid `API_KEY`, or a missing Doubao Cookie, returns `503 configuration_error`; an invalid fallback target language returns `400` when that fallback is selected. Hy target-language resolution prioritizes an explicit request value, then language hints/context, then `HY_DEFAULT_TARGET_LANG` or `zh`. An unsupported explicit Hy language returns `400` with supported codes.

## Example request

Set `WORKER_URL` to the deployment output's origin (for example, `https://lingostack.<subdomain>.workers.dev`, without `/v1`) and keep the client key in a protected `API_KEY` environment variable. Check the process and model list, then perform a real translation. The first two succeeding does not prove upstream translation is available:

```sh
curl "$WORKER_URL/health"
curl "$WORKER_URL/v1/models" -H "Authorization: Bearer $API_KEY"
```

### Hy plain text

```sh
curl "$WORKER_URL/v1/chat/completions" \
  -H "Authorization: Bearer $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"model":"hy-translation","target_lang":"zh","messages":[{"role":"user","content":"Hello world."}],"stream":false}'
```

Set the model to `doubao-translation` to use Doubao (a configured Cookie is required). In an OpenAI-compatible client, use `https://<worker-host>/v1` as the Base URL and the value of `API_KEY` as the client key.

### Doubao subtitles and compatibility SSE

```sh
curl -N "$WORKER_URL/v1/chat/completions" \
  -H "Authorization: Bearer $API_KEY" \
  -H 'Content-Type: application/json' \
  -H 'x-doubao-context-mode: subtitle' \
  -d '{"model":"doubao-translation","target_lang":"zh","messages":[{"role":"user","content":"Hello.\n%%\nHow are you?"}],"stream":true,"stream_options":{"include_usage":true}}'
```

`%%` occupies its own line. `subtitle` sends in-cue line breaks and blank lines with the text upstream, without guaranteeing verbatim line preservation in the translation; `subtitle-context` additionally stitches Doubao sentences and approximately redistributes the result. Hy ignores the mode header and translates nonempty lines. JSON text is in `choices[0].message.content`. SSE is sent only after translation is ready, ends with `data: [DONE]`, and reports compatibility usage of zero.

For valid settings, target-language priority is body `target_lang` → `x-doubao-target-lang` → a leading user translation directive → `system` / `developer` hints → the selected provider's fallback. Send explicit language codes rather than relying on ambiguous prompts; do not send an empty string to select a default. Hy distinguishes Cantonese `yue` from Traditional Chinese `zh-TR`. See the [API guide](../docs/API.en.md) for complete fields, language rules and shell differences.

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

Requests exceeding body, text, unit or batch limits return `413 request_too_large`. Hy sends one nonempty-line unit per upstream call; its `%%` markers and blank lines stay local, and Hy does not stitch adjacent subtitle sentences before sending them upstream. In Doubao subtitle modes, only cue boundaries stay local; in-cue line breaks and blank lines go upstream. Doubao `subtitle-context` uses an 800-character stitching threshold.

Worker translation calls have a 45-second per-call timeout and a 90-second total timeout; Hy anonymous login has a separate 10-second timeout. `DOUBAO_MAX_CONCURRENCY` controls Doubao batch concurrency and `HY_MAX_CONCURRENCY` controls Hy unit concurrency (1–6, default 6); Hy and Doubao each have a throttle shared inside the isolate that caps in-flight calls and handles 429 backoff (Hy also has a 100 ms start spacing and a short-text cache). `/health` only checks the Worker process, not upstream availability.

## Errors and retries

Errors use an OpenAI-style JSON envelope with `error.code`; Worker responses include `x-request-id`. Common HTTP statuses: `400` invalid request, language or unsupported feature; `401` invalid API Key; `404` unknown path/model; `405` unsupported method; `413` request too large; `429` upstream rate limit; `499` request cancelled; `502` upstream failure; `503` Worker configuration error; `504` request timeout.

Network failures and upstream 5xx responses are retried at most once. On Hy 401/403, the Worker obtains a fresh anonymous login and retries once; a Hy 429 is retried up to 3 times with backoff by the throttle, then returned as 429 with `Retry-After`. A plain Doubao 429 is retried up to 2 times the same way; Doubao's risk-control quota codes are never retried. Worker responses include CORS headers; preflight permits `authorization`, `content-type`, `x-api-key`, `x-doubao-target-lang`, `x-doubao-scene` and `x-doubao-context-mode`, and exposes `retry-after` and `x-request-id`.

| Symptom | Check first |
| --- | --- |
| `401` | Compare `Authorization: Bearer` or `x-api-key` with the current Worker's `API_KEY`, not an upstream Cookie |
| `503 configuration_error` | Verify key format for this deployment and Cookie presence for Doubao; a new Worker does not copy old Secrets automatically |
| `400` / `404` / `405` | Verify the Chat Completions path, POST method, model and target language; avoid a duplicated `/v1` in the Base URL |
| `413` | Check request bytes, total characters, unit and batch limits; split within those limits before resubmitting |
| `429` / `502` / `504` | Reduce concurrency/frequency and check upstream status and Cookies; avoid infinite retries and retain redacted `error.code` / `x-request-id` |
| `/health` works but translation fails | Health does not test upstreams; separately test Hy and Cookie-configured Doubao with short, nonsensitive text |
| SSE takes time to start / `499` | SSE waits for translation completion; inspect client timeouts/cancellation rather than treating it as live streaming |

### Launch and privacy checks

- Store `API_KEY` / Cookies as Secrets. Never commit `.dev.vars`, exported credentials or sensitive source text; keep keys out of URLs.
- Restrict users, frequency and quotas; monitor Cloudflare and upstream costs. CORS is not access control.
- Text is sent upstream. Review data handling and logging across clients, proxies, Cloudflare and upstreams; redact and configure retention as needed.
- For upgrade cutovers, retain the existing service and rollback settings. Verify Secrets, vars, routes and custom domains for the target Worker before switching traffic.

See the [operations guide](../docs/OPERATIONS.en.md) for full launch, migration and troubleshooting procedures.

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

`worker/worker.js` is generated: `worker/scripts/build.mjs` bundles `worker/src/worker-entry.mjs` and the shared root `src/` into one ES module. Do not edit the generated file by hand; rebuild after changing shared source. `npm run build` generates the bundle, runs a Node syntax check, executes `test-hardening.mjs` regressions and checks bundle size. `npm run check` is read-only and verifies the generated bundle against current source. `npm run dev` starts Wrangler's local development server. See the [development guide](../docs/DEVELOPMENT.en.md) for the architecture and maintenance checklist.

## Disclaimer summary

LingoStack is an independent, unofficial open-source tool for learning, research and integration. Third-party names and trademarks do not imply affiliation, official support or endorsement; interface compatibility does not replace permission to use an upstream API. Follow applicable rules, upstream terms, access permissions and quotas; do not abuse services. Third-party web interfaces may change at any time, with no project availability commitment or SLA. Text submitted for translation is sent to the selected upstream. Deployers must manage processors such as Cloudflare, access permissions, data handling and log retention, and protect Cookies, anonymous tokens and service keys. Do not submit credentials or sensitive text. Deployers are responsible for costs, account limits and service operations. Translation may contain errors or omissions and subtitle alignment is approximate; consequential or professional uses require human review.

MIT “as is” warranty and liability limitations apply only to the extent permitted by applicable law, preserve mandatory rights, and do not replace [LICENSE](../LICENSE) or [NOTICE](../NOTICE). Read the [full English disclaimer](../DISCLAIMER.en.md) / [中文免责声明](../DISCLAIMER.md) before deploying. For security reports, first contact maintainers without sensitive information, confirm a private channel, then share a redacted reproduction.

## Credits and license

- The Doubao translation kernel is derived from [mu-zi-lee/magpie-doubao-translate](https://github.com/mu-zi-lee/magpie-doubao-translate); this repository implements the Worker form.
- Plugin protocol ecosystem reference: [yetone/magpie](https://github.com/yetone/magpie).
- Hy implementation reference: [cdredfox/magpie-hy-translate](https://github.com/cdredfox/magpie-hy-translate); see root [NOTICE](../NOTICE).

Released under the root [MIT license](../LICENSE).
