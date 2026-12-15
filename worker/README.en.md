<div align="center">

# 译栈 · LingoStack · Cloudflare Worker

*One stack, many languages.*

**Doubao and Tencent Hy translation behind OpenAI Chat Completions, deployed on Cloudflare.**

[简体中文](README.md) · [English](README.en.md) · [项目中文说明](../README.md) · [Project English guide](../README.en.md)

</div>

---

## Navigation

[Features and endpoints](#features-and-endpoints) · [Deploy](#deploy) · [Upgrade cutover](#deployment-configuration-and-upgrade-cutover) · [Configuration](#configuration-variables) · [Example requests](#example-requests) · [Limits](#request-limits) · [Troubleshooting](#errors-and-retries) · [Development](#development-tests-and-generated-bundle) · [Disclaimer](#disclaimer-summary)

Full guides: [API and configuration](../docs/API.en.md) · [Deployment and operations](../docs/OPERATIONS.en.md) · [Architecture and development](../docs/DEVELOPMENT.en.md).

## Features and endpoints

`worker/` is this repository's Cloudflare Worker form and shares the translation core in the root `src/`. It implements only the plain-text OpenAI `POST /v1/chat/completions`; Responses and Anthropic Messages are not implemented.

It suits OpenAI-compatible clients that need their own HTTP entry point. If you only use magpie, start with the [plugin install notes in the root README](../README.en.md#magpie-plugin): sign-in is managed by the host and no Worker needs to be deployed. The Worker is not a general chat model and does not replace the upstream's terms of use.

| Path | Purpose | Authentication |
| --- | --- | --- |
| `GET /health` | Reports the health of the Worker process | No Key |
| `GET /v1/models` | Lists the 3 Doubao models and `hy-translation` | Key required |
| `POST /v1/chat/completions` | JSON or compatibility SSE translation | Key required |
| `OPTIONS` | CORS preflight | No Key |

- Doubao models: `doubao-translation`, `volcengine-translate`, `microsoft-translator`. The default is **Doubao Translation** (`doubao-translation`); `doubao-ai` is a compatibility alias.
- Hy model: `hy-translation`; the older id `hy` is still accepted. Hy uses an anonymous device identity with no user account, and Hy-only use needs no Doubao Cookie.
- The language mapping is covered offline against Read Frog's 180 labels (178 codes after de-duplication); the Hy target language table has 38 codes. Mapping coverage does not mean every language is available or of guaranteed quality on the upstream models.
- Only the last plain-text `user` message is translated. `system` / `developer` messages can be used to infer the target language, or you can set it directly with `target_lang` or `x-doubao-target-lang`.
- Segment boundaries and a standalone `%%` line are reassembled locally. In `default` mode blank lines and line breaks between lines also stay local; line breaks inside a subtitle cue are sent upstream, so whether they survive in the translation depends on the upstream. `x-doubao-context-mode` accepts `default`, `subtitle` and `subtitle-context`: the last two affect subtitle splitting and context stitching on Doubao only. Hy does not use this header and does not stitch subtitle-context sentences.
- `stream: true` returns compatibility SSE, but it is sent only after the whole translation finishes; it is not word-by-word streaming. The usage in the response is 0.
- The Worker validates only some unsupported fields, which is narrower than the magpie plugin's Chat Completions field validation. The service handles text only and offers no tools, multimodal input, reasoning or structured generation.

## Deploy

Node.js 24 or newer and npm are required. From the repository root:

```sh
cd worker
npm ci

# Client API Key: at least 16 characters, no whitespace
npx wrangler secret put API_KEY

# Needed only when offering Doubao translation; use your own Cookie. Hy-only use needs none
npx wrangler secret put DOUBAO_SESSION_ID

npm run build
npm run deploy
```

For local development, put variables in `.dev.vars` (never commit it), or copy `.dev.vars.example` and uncomment what you need, then run:

```sh
npm run dev
```

- `API_KEY` is required for both `/v1/chat/completions` and `/v1/models`. Clients can send `Authorization: Bearer <API_KEY>`; `x-api-key` is also accepted, and Bearer wins if both are given. A missing or malformed `API_KEY` makes the Worker return a configuration error, and a mismatched Key returns 401.
- `DOUBAO_SESSION_ID` can be a `sessionid` value, a full Cookie header or a browser-exported Cookie JSON; only `sessionid` or `sessionid_ss` is needed. The older variable `DOUBAO_COOKIE` remains a compatibility fallback.
- Cloudflare settings are in [`wrangler.jsonc`](wrangler.jsonc). Use encrypted Secrets for credentials and never write them into configuration files in the repository.

## Deployment configuration and upgrade cutover

The Worker package is `lingostack-worker`, and `name` in [`wrangler.jsonc`](wrangler.jsonc) is `lingostack`. Wrangler uses the `name` in the configuration to find the deployment target, so before upgrading an existing service, confirm that this value is the Worker you mean to update.

If `name` differs from your existing service, it is a separate deployment target: nothing is copied automatically and the original service is not deleted. With `workers.dev` enabled, the address for `lingostack` is `https://lingostack.<subdomain>.workers.dev`; see the [Cloudflare workers.dev documentation](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/) for the rules.

1. Keep the existing Worker and client configuration, and record the current address, Secret names, vars, routes, custom domains and other bindings. Do not commit plaintext credentials when backing up configuration.
2. Set the required Secrets (such as `API_KEY` and `DOUBAO_SESSION_ID`) and vars separately for a separate deployment target, and check routes, custom domains and other bindings one by one. Changing the local `name` does not copy Secrets or live configuration; plan route and domain switches on their own.
3. Test authentication, `/v1/models`, real translation and client compatibility on the target address first. Then switch the client Base URL or route as planned, checking the model ids and credential variables the client uses.
4. After the switch, watch errors, rate limits and cost, and keep the rollback configuration and the original service. Decide when to retire the original service yourself, once the target is stable.

Changing the configuration in the repository does not deploy, move live configuration or delete a service.

## Configuration variables

| Variable | Required | Default / notes |
| --- | --- | --- |
| `API_KEY` | Yes | Client authentication key; at least 16 characters and no whitespace |
| `DOUBAO_SESSION_ID` | Doubao only | Doubao Cookie; the compatibility variable `DOUBAO_COOKIE` also works |
| `DOUBAO_DEFAULT_TARGET_LANG` | No | `zh`, default Doubao target language |
| `DOUBAO_DEFAULT_SCENE` | No | `2`, Doubao scene, range 1–6 |
| `DOUBAO_MAX_CONCURRENCY` | No | `4`, Doubao batch concurrency, range 1–4 |
| `HY_MAX_CONCURRENCY` | No | `6`, Hy unit concurrency, range 1–8 |
| `HY_DEFAULT_TARGET_LANG` | No | Hy's default target language is `zh`; when unset, Hy does not inherit the Doubao language variable |

The `vars` in `wrangler.jsonc` already carry the defaults for `DOUBAO_DEFAULT_TARGET_LANG`, `DOUBAO_DEFAULT_SCENE`, `DOUBAO_MAX_CONCURRENCY` and `HY_MAX_CONCURRENCY`. A concurrency variable outside its range returns `503 configuration_error` and is not silently corrected.

Set the Doubao scene for one request with `x-doubao-scene`; otherwise `DOUBAO_DEFAULT_SCENE` is used. The Worker does not read `doubao_scene` from the body. A missing or invalid `API_KEY` and a missing Doubao Cookie return `503 configuration_error`; an invalid default target language that is actually used returns `400`. Hy's target language comes first from an explicit request value, then from the prompt / context, and finally falls back to `HY_DEFAULT_TARGET_LANG` or `zh`; an explicit unsupported Hy language returns `400` and lists the available codes.

## Example requests

Set `WORKER_URL` to the origin from the deploy output (for example `https://lingostack.<subdomain>.workers.dev`, without `/v1`) and keep the client Key in the protected environment variable `API_KEY`. Check the process and the model list first, then send a real translation; the first two succeeding does not mean upstream translation works:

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

Change the model to `doubao-translation` to use Doubao (a Cookie must be configured). A generic OpenAI client can set its Base URL to `https://<worker-host>/v1` and use `API_KEY` as its API Key.

### Doubao subtitles and compatibility SSE

```sh
curl -N "$WORKER_URL/v1/chat/completions" \
  -H "Authorization: Bearer $API_KEY" \
  -H 'Content-Type: application/json' \
  -H 'x-doubao-context-mode: subtitle' \
  -d '{"model":"doubao-translation","target_lang":"zh","messages":[{"role":"user","content":"Hello.\n%%\nHow are you?"}],"stream":true,"stream_options":{"include_usage":true}}'
```

`%%` must be on its own line. `subtitle` sends text including line breaks and blank lines inside a cue to the upstream and does not guarantee the translation keeps each line unchanged; `subtitle-context` also does Doubao sentence stitching and approximate refilling. Hy ignores the mode header and translates non-empty lines only. The JSON translation is in `choices[0].message.content`; SSE is sent once the translation is ready and ends with `data: [DONE]`, and usage is the compatibility value 0.

Target language priority under valid settings: body `target_lang` → `x-doubao-target-lang` → a translation instruction on the first line of the user message → a `system` / `developer` hint → the provider's default. Pass a language code explicitly instead of relying on vague hints, and do not send an empty string to select the default. Hy distinguishes Cantonese `yue` from Traditional Chinese `zh-TR`. For the full fields, language rules and shell differences see the [API guide](../docs/API.en.md).

## Request limits

Character counts use JavaScript string length (UTF-16 code units); the HTTP body limit is counted in bytes separately. The Worker's 256 KiB body limit leaves room for 20,000 characters of input and the JSON wrapper, and the input is still bound by the character, unit and batch limits below.

| Limit | Doubao | Hy |
| --- | ---: | ---: |
| HTTP request body | 256 KiB | 256 KiB |
| Total text | 20,000 chars | 40,000 chars |
| Single translation unit | 10,000 chars | 10,000 chars |
| Translation units | Up to 200 | Up to 200 (4 batches of at most 50) |
| Upstream batches | Up to 4; ≤ 50 units and ≤ 10,000 chars per batch | Up to 4; ≤ 50 units and ≤ 10,000 chars per batch |
| Raw bytes per upstream response | 512 KiB | 512 KiB |
| Final translated text (UTF-8) | 256 KiB | 256 KiB |

Exceeding the request, text, unit or batch limits returns `413 request_too_large`. Hy's upstream receives one non-empty line unit per call; Hy's `%%` and blank lines are kept by local code, and adjacent subtitle sentences are never joined before being sent upstream. In Doubao subtitle mode only the cue boundaries stay local, and line breaks and blank lines inside a cue are sent upstream. Doubao `subtitle-context` closes a joined group at 800 characters.

**Timeouts:** 45 seconds per translation call and 90 seconds for the whole translation; Hy anonymous login has its own 10-second deadline.

**Concurrency and throttling:** Doubao batch concurrency is set by `DOUBAO_MAX_CONCURRENCY`, and Hy unit concurrency by `HY_MAX_CONCURRENCY` (1–8, default 6). Each provider has one throttle shared inside the same isolate that controls the number in flight and 429 backoff: Hy's in-flight cap is 8 with a 100 ms start spacing, and Doubao's in-flight cap is 4. Requests that arrive together share these caps.

**Short-text cache:** for units of at most 1,000 characters, identical texts within one request are sent once and cached in isolate memory for 30 minutes (up to 1,000 entries per provider); nothing is written to disk.

`/health` checks only the Worker process and does not verify that the upstream services work.

## Errors and retries

Errors use an OpenAI-style JSON envelope with an `error.code`, and Worker responses carry `x-request-id`. Common statuses: `400` invalid request, language or unsupported feature; `401` wrong API Key; `404` unknown path or model; `405` method not supported; `413` request over a limit; `429` upstream rate limit; `499` request canceled; `502` upstream error; `503` Worker configuration error; `504` request timeout.

- Network failures and upstream 5xx are retried at most once.
- On a Hy 401/403 the Worker signs in anonymously again and retries once. A Hy 429 is retried with backoff by the throttle at most 3 times, and if it still fails it is returned as 429 with `Retry-After`.
- A plain Doubao 429 is retried with backoff at most 2 times in the same way; its risk-control quota codes (`upstream_quota_exceeded`) are never retried.
- API responses from the Worker carry CORS headers. Preflight allows `authorization`, `content-type`, `x-api-key`, `x-doubao-target-lang`, `x-doubao-scene` and `x-doubao-context-mode`, and exposes `retry-after` and `x-request-id`.

| Symptom | Check first |
| --- | --- |
| `401` | Whether `Authorization: Bearer` or `x-api-key` matches this Worker's `API_KEY`; it is not an upstream Cookie |
| `503 configuration_error` | Whether this deployment's Key has a valid format; whether the Cookie exists when using Doubao; whether the concurrency variables are in range; a separate deployment target does not copy old Secrets |
| `400` / `404` / `405` | The Chat Completions path, POST method, model and target language; keep only one `/v1` in the client Base URL |
| `413` | Check request bytes, total characters, units and the batch table together; split to the limits and resubmit |
| `429` / `502` / `504` | Lower concurrency and frequency, check upstream status and Cookies; avoid endless retries and keep the redacted `error.code` and `x-request-id` |
| `/health` succeeds but translation fails | The health check does not verify the upstream; test Hy and Doubao (with a Cookie configured) separately with short text that contains nothing sensitive |
| SSE waits long for its first part / `499` | SSE is sent after the translation completes; `499` means the caller disconnected before the response, so check the caller's timeout and cancellation logic and do not treat it as a live stream |

### Launch and privacy checks

- Keep `API_KEY` and the Cookie in Secrets. Do not commit `.dev.vars`, exported credentials or sensitive text, and keep the Key out of URLs.
- Restrict who can use it, set rate and quota limits, and monitor Cloudflare and upstream cost. CORS is not access control.
- The text is sent to the upstream. Check the data handling and logging policies of the client, proxy, Cloudflare and upstream, and redact and set retention as needed.
- When cutting over an upgrade, keep the existing service and a rollback configuration, verify the target Worker's Secrets, vars, routes and custom domains separately, and then switch traffic.

For the full launch, migration and troubleshooting procedures see the [operations guide](../docs/OPERATIONS.en.md).

## Development, tests and generated bundle

```sh
# Repository root: plugin unit / integration tests
npm test

# From worker/: build and run Worker regression tests
cd worker
npm run build

# Run regressions alone, or verify the generated bundle matches source exactly
npm test
npm run check
```

`worker/worker.js` is a generated artifact: `worker/scripts/build.mjs` bundles `worker/src/worker-entry.mjs` and the shared root `src/` into one ES module. Do not edit it by hand, and rebuild after changing any shared source. `npm run build` generates the file, runs a Node syntax check, runs the `test-hardening.mjs` regressions and checks the size limit (50,000 bytes); `npm run check` writes nothing and only verifies that the generated file matches the current source. `npm run dev` starts the local Wrangler dev server. Directory roles and maintenance checks are in the [development guide](../docs/DEVELOPMENT.en.md).

## Disclaimer summary

LingoStack is an independent, unofficial open-source tool for learning, research and integration. Third-party names and trademarks do not imply affiliation, official support or endorsement, and interface compatibility does not replace authorization to use an upstream API. Follow applicable rules, upstream terms, access rights and quotas, and do not abuse the services. Third-party web interfaces can change at any time and this project makes no availability or SLA commitment. The text you translate is sent to the chosen upstream. Deployers must manage Cloudflare and other processors, access, data handling and log retention themselves, protect Cookies, anonymous tokens and service keys, and avoid submitting credentials or sensitive text. Cost, account rate limits and operating the deployment are the deployer's responsibility. Translations may contain errors or omissions and subtitle alignment is approximate; review important or professional content manually.

The MIT "as is" warranty and liability limits apply only to the extent applicable law allows, do not exclude mandatory rights, and do not replace the [LICENSE](../LICENSE) and [NOTICE](../NOTICE). Read the [full Chinese disclaimer](../DISCLAIMER.md) / [English disclaimer](../DISCLAIMER.en.md) before deploying. To report a security issue, first contact the maintainer without sensitive details, confirm a private channel, and then share redacted reproduction material.

## Credits and license

- The Doubao translation core comes from [mu-zi-lee/magpie-doubao-translate](https://github.com/mu-zi-lee/magpie-doubao-translate); this Worker form is implemented in this repository.
- The plugin protocol ecosystem follows [yetone/magpie](https://github.com/yetone/magpie).
- The Hy implementation builds on [cdredfox/magpie-hy-translate](https://github.com/cdredfox/magpie-hy-translate); attribution is in the root [NOTICE](../NOTICE).

This project is released under the [MIT license](../LICENSE).
