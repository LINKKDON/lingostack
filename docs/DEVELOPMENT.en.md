# LingoStack development and architecture

[简体中文](DEVELOPMENT.md) · [Project](../README.en.md) · [API reference](API.en.md) · [Operations](OPERATIONS.en.md)

## 1. Environment and first checks

Use Node.js ≥24 and npm. The root package has no runtime npm dependencies; the plugin runs inside magpie (Bun). Passing Node tests does not certify every host version. Worker build tools are locked in the separate Worker package.

```sh
git clone https://github.com/LINKKDON/lingostack.git
cd lingostack
npm --prefix worker ci
npm test
npm --prefix worker run build
node worker/scripts/build.mjs --check
git diff --check
```

The existing root tests do not require an initial `npm install`. `npm --prefix worker ci` installs development tools, not shared-core runtime dependencies. For local Worker development, configure private variables as described in [Operations](OPERATIONS.en.md), then run `npm --prefix worker run dev`. Calls to real upstream services from that session are external requests, unlike the offline tests.

## 2. One core, two shells

```text
magpie host → src/index.mjs / src/hy/plugin.mjs → shared text processing → Doubao / Hy
HTTP client → worker/src/worker-entry.mjs       ↗
                         ↓ build
                  worker/worker.js
```

- **Plugin shell:** registers `doubao-translation` and `txhy-translate`, reads host authentication and package-level options, and supplies loaders. Branding changes must preserve provider IDs, model IDs and virtual Base URLs.
- **Worker shell:** owns routing, API Key authentication, environment bindings and CORS. It reuses the shared core rather than importing the plugin's Node-specific entry point.
- **Generated output:** `worker/worker.js` is a bundled single-file ESM. Regenerate it instead of editing it directly. The build rejects `node:` references in the Worker dependency graph.
- **Intentional differences:** limits, timeouts, field validation and authentication differ between shells. See the [API reference](API.en.md); sharing a core does not make every outer behavior identical.

The module map and behavioral constraints are maintained in [CONTRACT](../CONTRACT.md). Main change locations:

| Change | Main location | Verify |
| --- | --- | --- |
| Request/response protocol | [protocols](../src/protocols.mjs), [Worker shell](../worker/src/worker-entry.mjs) | Last user message, text validation, SSE/JSON differences |
| Language selection | [lang](../src/lang.mjs), [Hy languages](../src/hy/langs.mjs), [Hy plugin](../src/hy/plugin.mjs) | Explicit targets, source versus target, `yue` / `zh-TR` |
| Splitting and reconstruction | [units](../src/units.mjs) | Whitespace, CRLF, `%%`, order, intact Unicode surrogate pairs |
| Transport and identity | [Doubao](../src/doubao.mjs), [Hy upstream](../src/hy/upstream.mjs) | Bounded I/O, timeouts, retry budgets, cancellation isolation for login waiters |
| Size/concurrency constants | [limits](../src/limits.mjs) | Both shells, public-entry boundary tests, four README tables |
| Package/deployment metadata | [root manifest](../package.json), [Worker manifest](../worker/package.json), [Wrangler](../worker/wrangler.jsonc) | Lockfile, embedded icon, docs, compatible IDs |

## 3. What regression tests establish

`npm test` runs root language, unit, protocol, plugin integration, lifecycle/cancellation, documentation and package metadata tests. `npm --prefix worker run build` bundles, checks syntax, runs Worker hardening tests and enforces the 45,000-byte output budget. `npm --prefix worker run check` only checks that the committed bundle exactly matches current source.

Tests mock upstream services. They establish behavior for given responses, not current live availability, translation quality, throughput or rate-limit thresholds. Record real integration tests separately with date, environment, samples and redacted results. Do not inject personal Cookies into CI.

Prefer public loader or Worker fetch tests over helper-only assertions when fixing bugs:

1. Reproduce the failure, then assert the corrected behavior.
2. Cover cancellation before and during work, multiple shared-login waiters, and the shared network/5xx retry budget.
3. Test raw response overflow for JSON and SSE; cover chunk boundaries, trailing data after `[DONE]`, and reader cleanup.
4. Include short translations, emoji/astral characters, CRLF, blank lines and standalone `%%` in reconstruction tests.
5. Verify sibling cancellation and no new work after the first failure; preserve that original error.

## 4. Change and release checklist

- [ ] Update source, regression tests and both language references; sync all four README tables when limits change.
- [ ] Keep zero runtime npm dependencies; add development tools and lockfile entries only where needed.
- [ ] Keep real Cookies, tokens, API Keys and sensitive source text out of logs, fixtures, screenshots, Issues and Git history.
- [ ] Pass `npm test`, the complete Worker build, bundle synchronization and `git diff --check`.
- [ ] Inspect root package contents with `npm pack --dry-run --cache /tmp/lingostack-npm-cache`; include both READMEs, disclaimers, LICENSE and NOTICE.
- [ ] Update the [root changelog](../CHANGELOG.md) and applicable [Worker changelog](../worker/CHANGELOG.md). Put unreleased work under Unreleased; synchronize both manifests and the Worker lockfile when bumping versions.
- [ ] Have an independent reviewer inspect the final diff, test results and bundle. Re-review follow-up fixes rather than substituting author self-review.
- [ ] Mark deployment or live validation complete only after performing it. A commit, successful build or dry-run is not a live deployment.

The [historical review](ANALYSIS.md) preserves old metrics and superseded proposals; it is not the current development contract. See [LICENSE](../LICENSE), [NOTICE](../NOTICE) and the [disclaimer](../DISCLAIMER.en.md) for licensing, attribution and use boundaries.
