# LingoStack deployment, migration and operations

[简体中文](OPERATIONS.md) · [Project](../README.en.md) · [Worker quick start](../worker/README.en.md) · [API reference](API.en.md)

## 1. Choose a deployment shape

- **Inside magpie only:** install `github:LINKKDON/lingostack` and use host-managed authentication. No Worker deployment or Worker API Key is needed.
- **Generic OpenAI clients or your own services:** deploy the Worker and configure its API Key for `/v1/models` and `/v1/chat/completions`. Clients normally use `https://<worker-host>/v1` as their Base URL; direct HTTP requests use the full `/v1/chat/completions` path. Avoid a duplicated `/v1/v1`.
- **Anonymous Hy only:** no Doubao Cookie is needed, but the Worker API Key remains mandatory. Anonymous device login does not mean unlimited quota, hidden network origin or no data processing.

There are no built-in per-user quotas, multi-key rotation, persistent job queues or service-level SLA. Callers sharing a Key share access to the service. For a public multi-tenant service, design access control, quotas, rate limits and spending protection separately; CORS is not sufficient.

## 2. Variables, credentials and local development

From the repository root:

```sh
npm --prefix worker ci
cp worker/.dev.vars.example worker/.dev.vars
# Edit worker/.dev.vars locally: API_KEY is required; add DOUBAO_SESSION_ID for Doubao
npm --prefix worker run dev
```

Worker ignore rules exclude `.dev.vars`, not copies elsewhere, screenshots, terminal output or previous Git history. The example contains no real values. Keep actual credentials ignored and do not force-add them to Git.

Use Cloudflare Secrets in production instead of putting API Keys or Cookies in version-controlled `vars`:

```sh
cd worker
npx wrangler login
npx wrangler secret put API_KEY
# Doubao models only:
npx wrangler secret put DOUBAO_SESSION_ID
npm run build
npm run deploy
```

These include explicit login and deployment commands; reading or editing documentation does not execute them. For an existing Worker, `wrangler secret put` also creates and immediately deploys a new version; it is not merely local preparation. For gradual deployments, consult the official versioned Secret commands and plan the rollout first. Generate an independent random API Key using a password manager or equivalent: at least 16 characters and no whitespace. Length validation does not guarantee entropy. See the [API reference](API.en.md) and [Worker configuration](../worker/README.en.md#configuration-variables) for all variables. `keep_vars` preserves dashboard plain/JSON variables for the same Worker; it does not copy Secrets, routes or configuration between Workers.

References: [Cloudflare Secrets](https://developers.cloudflare.com/workers/configuration/secrets/) · [Wrangler local environment variables](https://developers.cloudflare.com/workers/local-development/environment-variables/).

## 3. Minimum readiness checks

Set `WORKER_URL` to the Worker origin without a trailing `/v1`, and `API_KEY` to your configured value. Avoid exposing expanded keys in shared terminals or logs. The translation example contacts a real upstream, sends text and may count toward service usage.

```sh
curl --fail-with-body "$WORKER_URL/health"
curl --fail-with-body "$WORKER_URL/v1/models" \
  -H "Authorization: Bearer $API_KEY"
curl --fail-with-body "$WORKER_URL/v1/chat/completions" \
  -H "Authorization: Bearer $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"model":"hy-translation","target_lang":"zh","messages":[{"role":"user","content":"Hello."}]}'
```

1. `/health` is public and only proves that the Worker handles requests. It does **not** validate upstreams, the API Key or Cookies.
2. `/v1/models` returns a catalogue, not a live availability probe.
3. Send short translations separately through the Doubao/Hy models you intend to use; verify language, content and status.
4. Check that a wrong API Key yields `401`; test `stream: true` and `%%` reconstruction as needed. SSE waits for the complete translation, so allow enough client timeout.
5. Check Base URL, model, timeout and proxy settings in the actual client. A successful curl call does not validate that client's configuration.

## 4. Deployment configuration and upgrade cutover

| Object | Configuration | Checks |
| --- | --- | --- |
| GitHub repository | `LINKKDON/lingostack` | Point remotes, installation sources and your automation links to this repository |
| Plugin package | `lingostack` | Avoid enabling duplicate installations; back up host settings before upgrading |
| Worker package | `lingostack-worker` | A local package name does not mean a live service has been deployed |
| Wrangler target | `lingostack` | Verify name, account and environment; configuration from other targets is not copied automatically |
| Doubao / Hy primary models | `doubao-translation` / `hy-translation` | Select client models from the catalogue; configure providers, environment names and upstream accounts separately |

```sh
git remote set-url origin https://github.com/LINKKDON/lingostack.git
```

[Cloudflare's workers.dev rules](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/) derive the hostname from the Worker name: the new default target is `https://lingostack.<account-subdomain>.workers.dev`. Editing local `name` does not copy live resources.

- Preserve the old service and client configuration. Record Secret **names**, vars, bindings, routes, custom domains and deployment versions; manage plaintext values through private channels.
- Configure Secrets/vars on the new target and test its new address first. `wrangler secret put` and `deploy` target the selected name/environment; verify configuration and account before running them.
- Switch routes and custom domains separately; do not assume a hostname can bind to both targets at once. Keep a rollback target and configuration for the old service.
- Verify authentication, catalogue, translation, SSE, errors and client settings before switching traffic. Observe limits and costs before retiring the old service.
- After a plugin upgrade, verify model selection, credentials and options in the host. Reconfigure or sign in again where needed; software upgrades do not require recreating upstream accounts.

## 5. Troubleshooting

| Symptom | Check first | Action |
| --- | --- | --- |
| `503 configuration_error` | Worker API Key format; Cookie configured for Doubao requests | Set Secrets for the correct name/environment; Hy needs no Doubao Cookie |
| `401` | Matching Worker Key versus an upstream identity error code | Distinguish client Key failure from Cookie expiration before replacing credentials |
| `400` / `404` | `error.code`, model, path, target language and fields | Compare with the [API reference](API.en.md); this is translation, not general chat |
| `413` | HTTP bytes, UTF-16 length, units and batches | Split input on the client; raising timeouts does not solve capacity errors |
| `429` | Selected upstream rate limits | Reduce concurrency/frequency and respect Retry-After if returned; avoid immediate retry loops. Hy already retries a 429 3 times internally and Doubao retries a plain 429 2 times (risk-control quota codes are not retried); the returned Retry-After may be synthesized |
| `499` / `504` | Client/proxy timeouts and cancellation | Distinguish client cancellation from upstream timeout; reproduce with smaller input |
| `502` | Upstream payload, raw/output byte limits, format changes | Keep redacted error codes and timestamps, retest short text; do not assume expired credentials |
| `/health` succeeds but translation fails | Configuration and upstream path | The health route checks neither; perform a translation probe |
| SSE produces no immediate text | Translation is still running | SSE is wrapped after completion, not upstream token passthrough |
| Browser cross-origin failure | Preflight, custom headers, extra proxies | See accepted headers in the API reference; CORS is not authentication or an IP firewall |

## 6. Ongoing management and data processing

- **Credential rotation:** the Worker validates one `API_KEY`. Clients not updated after a change fail authentication; coordinate a switch window. Update Cookies separately for each Worker/plugin identity. A service Key is not an upstream Cookie.
- **Data minimization:** text goes to the selected upstream, and Cloudflare handles Worker requests. Anonymous Hy still uses device identity/tokens; do not describe it as untracked or free of third-party processing.
- **Logs:** there is no built-in translation-history database, but hosts, Wrangler, Cloudflare, proxies, clients and upstreams may log independently. Check your logging, retention and region settings rather than claiming end-to-end zero logging.
- **Monitoring:** observe statuses, latency and redacted error codes. Worker `x-request-id` identifies a request. Avoid recording Authorization, Cookies, anonymous tokens or full text.
- **Rollback:** retain tested Git revisions and deployment configuration. Reverting code does not restore changed Secrets, routes or client URLs; restore and probe each layer separately.
- **Issue reports:** include version/commit, plugin or Worker, model, target, request size, error code, a redacted reproduction and expected/actual behavior. Exclude credentials. For security issues, establish a private contact channel before sharing sensitive details or exploit material in public Issues.

Read the [disclaimer](../DISCLAIMER.en.md), [LICENSE](../LICENSE) and [NOTICE](../NOTICE) before deployment. This operational guide does not promise upstream availability, translation accuracy or free quotas.
