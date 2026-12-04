# LingoStack · 译栈 — Disclaimer and usage notes

[简体中文](DISCLAIMER.md) · [Project guide](README.en.md) · [Worker deployment guide](worker/README.en.md)

This document explains the project's purpose, data flow and usage responsibilities for users, contributors and deployers to assess before use. It is not legal advice and makes no legal determination for a particular jurisdiction, industry or use case. Specific obligations depend on applicable law, relevant service terms and the actual deployment. It does not replace or amend [LICENSE](LICENSE) or [NOTICE](NOTICE).

## 1. Independent project and third-party relationships

LingoStack · 译栈 is an independent open-source project offering tools for personal learning, research and translation integration, including a magpie plugin and a self-deployable Cloudflare Worker. It is not an official product of Doubao, Tencent Hy / Hunyuan, OpenAI, Cloudflare, magpie or any other relevant third party, and implies no affiliation, partnership, agency, certification or endorsement.

Product names, trademarks, service marks and model names in the documentation, interface and code belong to their respective owners. They are used only to identify compatibility, technical sources or connected services. The project's open-source license concerns the relevant software rights; it grants no additional rights to third-party trademarks, accounts, content or services.

## 2. Permissions, terms and responsible use

This project adapts third-party translation functionality into a compatible interface. It is not a substitute for official API permission, a service subscription, a commercial license or access rights. The ability to install, connect, use an anonymous session or pass tests does not grant any additional permission.

Users and deployers must determine the rules applicable to their location and use case, and follow upstream service terms, account agreements, access permissions, quotas, rate limits and content-handling requirements. Submit, translate and distribute only content you have the right to handle. Before providing a service to others, assess required permissions, privacy notices, user arrangements and ongoing operational obligations. Do not abuse shared resources, evade service restrictions or use the tool to infringe others' rights.

## 3. Unstable upstream interfaces and availability

The adapters depend on interfaces used by third-party websites or clients and on their current behavior, rather than an official public API with promised long-term support. Upstream providers may change interfaces, authentication, models, language support, quotas, response formats, regional availability or service policies at any time. They may also remove features, restrict accounts or interrupt service.

The project and its maintainers do not control those services or promise continued compatibility, accurate translations, specific performance, recovery times or a service-level agreement (SLA). Passing offline regressions, listing models or receiving a successful health check does not establish live upstream availability. Compatibility SSE does not imply live upstream token streaming. Prepare failure handling, human intervention and fallback options for critical workflows.

## 4. Text, credentials and privacy

- Text submitted for translation is sent to the selected third-party upstream. Splitting text into lines, subtitles or batches still sends the submitted translation text upstream for processing; the project does not promise local-only translation. Upstream data processing, retention or other use is governed by its actual policies and agreements. Do not assume it does not log, retain or otherwise process the content.
- The magpie host manages plugin credentials such as Doubao Cookies; Hy uses an anonymous device identity and related tokens. An anonymous identity does not mean unlinkability or complete anonymity. A Worker processes requests in its deployment environment and holds configured service keys and upstream credentials. Clients, hosts, proxies, Cloudflare and the selected upstream may participate in the relevant transmission or processing.
- Protect Cookies, anonymous tokens, `deviceId`, API Keys and other service secrets according to the access they grant. Use least privilege, restrict who and which clients can access them, secure storage and transport, and revoke or rotate credentials after exposure or expiry. A Worker API Key grants access to that deployment; it is not evidence of official permission to use an upstream service.
- Avoid submitting personal information, trade secrets, medical records, legal materials, financial information or other sensitive text. Where such processing is necessary, first establish an appropriate basis, applicable data arrangements and adequate protections. Do not put real credentials, sensitive text, full requests or URLs containing keys into source code, public issues, screenshots, test fixtures or version history.
- Deployers are responsible for understanding and configuring their service's processing chain, processors such as Cloudflare, regional and cross-border processing arrangements where applicable, access controls, log contents and retention, and disclosures to end users. Inspect Worker, platform observability, proxy and client log settings. Do not treat the project's behavior as a guarantee that the entire chain collects no data or keeps no logs. Deployers must assess their own data-protection obligations; maintainers do not make commitments on their behalf.

## 5. Translation quality, subtitles and human review

Machine translation may omit or add content, mistranslate terms, misidentify languages or lose context. Language mapping coverage and protocol compatibility do not guarantee quality, completeness, suitability or domain-specific accuracy.

Subtitle context stitching and translated-text reassembly are approximate, heuristic processes. Preserving separators, line breaks and character integrity does not establish accurate semantic, timeline or word-by-word alignment. Review the source, translation and subtitle presentation. Medical, legal, financial, safety-critical and other consequential content requires review by appropriately competent people. This tool's output does not replace professional judgment or professional services.

## 6. Costs, accounts and deployment operations

Open-source software or a currently free upstream feature does not mean the entire processing chain is free or will remain free. Cloudflare, networking, storage, logs, upstream accounts and other services may incur costs, consume quotas or change policies. Users and deployers must check pricing and quotas, configure budget alerts and bear the corresponding charges.

Account rate limits, expired credentials, feature restrictions, account suspension, outages, client misconfiguration and exposed deployments may affect use. Deployers must manage authentication, public access, updates, monitoring, backups, incident handling, user support and promises to their users. Commercial operation, resale or shared deployments require separate assessment of relevant permissions and operational responsibilities. Maintaining this code repository does not mean operating any self-hosted service or undertaking its operational obligations.

## 7. MIT license, warranties and liability boundaries

The project is released under the [MIT license](LICENSE), and the software and related documentation are provided “AS IS”. MIT includes exclusions of express or implied warranties and limitations of authors' and copyright holders' liability, including warranties of merchantability, fitness for a particular purpose and noninfringement. LICENSE contains the governing license text.

These warranty exclusions and liability limitations apply only to the extent permitted by applicable law. This document does not claim to remove all liability, exclude or limit liability that may not lawfully be excluded or limited, or reduce mandatory rights of consumers or other persons. Specific disputes and responsibilities depend on the applicable rules and actual facts.

When distributing or modifying the software, continue to comply with LICENSE requirements to retain copyright and permission notices, and preserve applicable source attributions and notices in NOTICE. Rebranding or renaming the repository does not change original copyrights, upstream project names or license ownership. This document does not replace those files or extend contributors' rights to third-party services or content.

## 8. Renaming and existing configuration

The LingoStack · 译栈 repository is `LINKKDON/lingostack`, the plugin installation source is `github:LINKKDON/lingostack`, the root package is `lingostack`, the Worker package is `lingostack-worker`, and the Wrangler deployment name is `lingostack`. Only the brand, package, repository and deployment names change. Doubao / Hy provider and model IDs, `BASE_URL`, environment variables and existing account IDs remain unchanged. Rebranding does not require recreating accounts.

Update or replace the old `github:LINKKDON/magpie-translate` plugin entry in the host with the new source; avoid enabling both packages at once to prevent duplicate registration. Unchanged provider and model IDs do not guarantee that the host automatically migrates credentials or settings stored under a package name. Verify configuration and reconfigure or sign in if needed; upstream accounts do not need to be recreated.

Changing the Wrangler name affects the deployment target and `workers.dev` URL. It does not automatically migrate Secrets, vars, routes or custom domains, or delete the old Worker. Retain the old service before migration, verify and configure the new target separately, and test it before switching clients. See [Worker migration instructions](worker/README.en.md#renaming-and-migrating-existing-deployments). Neither this document nor the repository rename itself performs a live deployment.

## 9. Reporting security issues

When reporting a vulnerability, accidental credential exposure or possible data leak, avoid publishing real Cookies, tokens, API Keys, personal information or sensitive source text. Use private vulnerability reporting if the repository has enabled it. Otherwise, first contact maintainers without sensitive details, confirm a private communication channel, and then share redacted reproduction steps, affected versions and an impact description. Do not assume an unpublished email address or response deadline exists.

If your credentials have been exposed, also revoke or rotate them and inspect your own deployment, logs and access records. Submitting a report does not create an additional maintainer commitment to acceptance, a repair deadline or compensation, and does not affect obligations under applicable law.
