<div align="center">

# 译栈 · LingoStack · Cloudflare Worker

*一栈连接，多语相通。*

**把豆包和腾讯 Hy 翻译服务接入 OpenAI Chat Completions。**

[简体中文](README.md) · [English](README.en.md) · [项目中文说明](../README.md) · [Project English guide](../README.en.md)

</div>

---

## 导航

[功能与选型](#功能与接口) · [部署](#部署) · [部署配置与升级](#部署配置与升级切流) · [配置](#配置变量) · [请求](#调用示例) · [限制](#请求限制) · [排障](#错误与重试) · [开发](#开发测试与生成文件) · [免责声明](#免责声明摘要)

完整指南：[API 与配置](../docs/API.md) · [部署与运维](../docs/OPERATIONS.md) · [架构与开发](../docs/DEVELOPMENT.md)。

## 功能与接口

`worker/` 是本仓库提供的 Cloudflare Worker 部署形态，共享根目录 `src/` 中的翻译内核。它只实现纯文本翻译的 OpenAI `POST /v1/chat/completions`；不实现 Responses 或 Anthropic Messages。

适合需要独立 HTTP 入口的 OpenAI 兼容客户端。若只在 magpie 内使用，优先考虑[根目录插件安装说明](../README.md#magpie-插件)，由宿主管理登录，无需额外部署 Worker。Worker 不等于通用聊天模型，也不代替上游使用许可。

| 路径 | 用途 | 认证 |
| --- | --- | --- |
| `GET /health` | 返回 Worker 进程健康状态 | 无需 Key |
| `GET /v1/models` | 列出 3 个 Doubao 模型和 `hy-translation` | 需要 Key |
| `POST /v1/chat/completions` | JSON 或兼容 SSE 翻译 | 需要 Key |
| `OPTIONS` | CORS 预检 | 无需 Key |

Doubao 模型为 `doubao-translation`、`volcengine-translate`、`microsoft-translator`；默认模型为 **Doubao Translation**（`doubao-translation`），`doubao-ai` 是兼容别名。Hy 模型为 `hy-translation`，旧名 `hy` 仍接受。Hy 使用匿名设备身份，无用户账号；仅使用 Hy 时不需要配置豆包 Cookie。

语言映射离线覆盖 Read Frog 的 180 个标签（178 个去重代码）；Hy 目标语言表有 38 个代码。映射覆盖不代表各上游模型对全部语言的可用性或质量保证。

请求只翻译最后一条纯文本 `user` 消息。`system` / `developer` 消息可用于推断目标语言；支持 `target_lang` 或 `x-doubao-target-lang` 指定目标语言。分段边界与独占行 `%%` 由本地重组；`default` 还在本地保留空白行和行间换行，字幕 cue 内的换行则会发送上游，译文中的保真取决于上游响应。`x-doubao-context-mode` 可选 `default`、`subtitle`、`subtitle-context`；后两种字幕分段和上下文拼接仅作用于 Doubao，Hy 路径不使用该头，也不做 subtitle-context 拼接。`stream: true` 返回兼容 SSE，但需等整段翻译结束后才发送；不提供逐字实时翻译。响应 usage 为 0。

Worker 只校验部分不支持字段；不等同于 magpie 插件较完整的 Chat Completions 字段校验。服务只处理文本，不提供工具、多模态、推理或结构化生成能力。

## 部署

需要 Node.js 24 或更新版本和 npm。从仓库根目录执行以下命令，进入 Worker 目录安装依赖、配置密钥并部署：

```sh
cd worker
npm ci

# 客户端 Bearer Key：至少 16 个字符，不含空白
npx wrangler secret put API_KEY

# 仅在提供 Doubao 翻译时配置本人 Cookie；仅 Hy 不需要
npx wrangler secret put DOUBAO_SESSION_ID

npm run build
npm run deploy
```

本地开发可将变量填入 `.dev.vars`（勿提交该文件），或复制 `.dev.vars.example` 后按需取消注释配置；运行：

```sh
npm run dev
```

`API_KEY` 对 `/v1/chat/completions` 和 `/v1/models` 必需。客户端可发送 `Authorization: Bearer <API_KEY>`，也接受 `x-api-key`；若两者都给出，Bearer 值优先。API Key 缺失或格式错误时 Worker 返回配置错误；Key 不匹配时返回 401。

`DOUBAO_SESSION_ID` 可填 `sessionid` 值、完整 Cookie Header 或浏览器导出的 Cookie JSON；只需 `sessionid` 或 `sessionid_ss`。旧变量 `DOUBAO_COOKIE` 仍作为兼容回退。Cloudflare 配置见 [`wrangler.jsonc`](wrangler.jsonc)；部署凭证请用加密 Secret，不要把密钥写入仓库中的配置文件。

## 部署配置与升级切流

译栈 · LingoStack 的 Worker 包名为 `lingostack-worker`，[`wrangler.jsonc`](wrangler.jsonc) 的 `name` 为 `lingostack`。Wrangler 使用配置中的 `name` 定位部署目标；升级现有服务前，应先确认该值与预期 Worker 一致。

若配置中的 `name` 与现有服务不同，应将其视为独立部署目标，而不是自动复制配置或删除现有服务。启用 `workers.dev` 时，`lingostack` 的地址为 `https://lingostack.<subdomain>.workers.dev`。地址规则见 [Cloudflare 官方 workers.dev 文档](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/)。

1. 保留现有 Worker 与客户端配置，记录当前地址、Secrets 名称、vars、routes、自定义域名和其他绑定；备份配置时勿把明文凭据提交到仓库。
2. 为独立部署目标单独设置所需 Secrets（如 `API_KEY`、`DOUBAO_SESSION_ID`）和 vars，逐项核对 routes、自定义域名及其他绑定。修改本地 `name` 不会复制 Secrets 或其他线上配置；路由与域名的切换须单独安排。
3. 先测试目标地址的鉴权、`/v1/models`、实际翻译与客户端兼容性，再按计划切换客户端 Base URL 或路由，并核对客户端使用的模型 ID 和凭据变量。
4. 切换后观察错误、限流与费用，保留回滚配置和原服务，确认目标服务稳定后再自行决定原服务的停用时间。

修改仓库配置本身不会执行部署、移动线上配置或删除服务。

## 配置变量

| 变量 | 必需 | 默认值 / 说明 |
| --- | --- | --- |
| `API_KEY` | 是 | 客户端认证密钥；至少 16 个字符且不能含空白 |
| `DOUBAO_SESSION_ID` | 仅 Doubao | 豆包 Cookie；也可用兼容变量 `DOUBAO_COOKIE` |
| `DOUBAO_DEFAULT_TARGET_LANG` | 否 | `zh`，Doubao 默认目标语言 |
| `DOUBAO_DEFAULT_SCENE` | 否 | `2`，Doubao 场景，范围 1–6 |
| `DOUBAO_MAX_CONCURRENCY` | 否 | `4`，Doubao 批次并发，范围 1–4 |
| `HY_MAX_CONCURRENCY` | 否 | `6`，Hy 翻译单元并发，范围 1–6 |
| `HY_DEFAULT_TARGET_LANG` | 否 | Hy 默认目标语言为 `zh`；未设置时 Hy 不继承 Doubao 的语言变量 |

通过 `x-doubao-scene` 设置请求的 Doubao 场景，否则读取 `DOUBAO_DEFAULT_SCENE`；Worker 不读取正文中的 `doubao_scene`。缺失或无效的 `API_KEY`、缺失的 Doubao Cookie 返回 `503 configuration_error`；实际被选用的默认目标语言若无效，则返回 `400`。Hy 的目标语言优先使用请求显式值，其次是提示/上下文，最后回退到 `HY_DEFAULT_TARGET_LANG` 或 `zh`；不支持的显式 Hy 语言返回 `400` 并列出可用代码。

## 调用示例

设置 `WORKER_URL` 为部署输出中的源地址（如 `https://lingostack.<subdomain>.workers.dev`，不含 `/v1`），将客户端 Key 保存在受保护环境变量 `API_KEY` 中。先检查进程与模型列表，再发起实际翻译；前两项成功不等于上游翻译可用：

```sh
curl "$WORKER_URL/health"
curl "$WORKER_URL/v1/models" -H "Authorization: Bearer $API_KEY"
```

### Hy 纯文本

```sh
curl "$WORKER_URL/v1/chat/completions" \
  -H "Authorization: Bearer $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"model":"hy-translation","target_lang":"zh","messages":[{"role":"user","content":"Hello world."}],"stream":false}'
```

把模型改成 `doubao-translation` 即可使用 Doubao（需要配置 Cookie）。通用 OpenAI 客户端可将 Base URL 设为 `https://<worker-host>/v1`，API Key 填 `API_KEY`。

### Doubao 字幕与兼容 SSE

```sh
curl -N "$WORKER_URL/v1/chat/completions" \
  -H "Authorization: Bearer $API_KEY" \
  -H 'Content-Type: application/json' \
  -H 'x-doubao-context-mode: subtitle' \
  -d '{"model":"doubao-translation","target_lang":"zh","messages":[{"role":"user","content":"Hello.\n%%\nHow are you?"}],"stream":true,"stream_options":{"include_usage":true}}'
```

`%%` 独占一行；`subtitle` 把包含 cue 内换行和空行的正文交给上游，不保证译文逐行原样保留；`subtitle-context` 另做 Doubao 句子拼接与近似回填。Hy 忽略该模式头，只做非空行翻译。JSON 译文位于 `choices[0].message.content`；SSE 在翻译就绪后发送，结束标志为 `data: [DONE]`，usage 为兼容用的 0。

目标语言在有效设置下按正文 `target_lang` → `x-doubao-target-lang` → user 首行翻译指令 → `system` / `developer` 提示 → 对应供应商默认值选择。请显式传语言码，避免依赖模糊提示；不要发送空字符串来选择默认值。Hy 区分粤语 `yue` 与繁体 `zh-TR`。完整字段、语言规则与外壳差异见 [API 指南](../docs/API.md)。

## 请求限制

字符数按 JavaScript 字符串长度（UTF-16 code units）计算；HTTP 正文上限另按字节计算。Worker 的 256 KiB 正文上限为 20,000 字符输入及 JSON 包装留出空间，输入仍受以下字符、单元和批次限制。

| 限制 | Doubao | Hy |
| --- | ---: | ---: |
| HTTP 请求体 | 256 KiB | 256 KiB |
| 正文字符总长 | 20,000 | 40,000 |
| 单翻译单元 | 10,000 | 10,000 |
| 翻译单元数 | 最多 200 | 最多 200（分 4 批，每批最多 50） |
| 上游批次 | 最多 4；每批 ≤ 50 单元且 ≤ 10,000 字符 | 最多 4；每批 ≤ 50 单元且 ≤ 10,000 字符 |
| 上游单次响应原始字节 | 512 KiB | 512 KiB |
| 最终译文 UTF-8 字节 | 256 KiB | 256 KiB |

超出请求、正文、单元或批次限制时以 `413 request_too_large` 返回。Hy 上游每次只接收一个非空行单元；Hy 的 `%%` 与空白行会由本地代码保留，不会把相邻字幕句子拼接后送往上游。Doubao 字幕模式中仅 cue 边界留在本地，cue 内换行、空行会发送上游。Doubao `subtitle-context` 的拼接收束阈值是 800 字符。

Worker 的单次翻译调用期限为 45 秒、整次翻译期限为 90 秒；Hy 匿名登录另有 10 秒期限。Doubao 批次并发由 `DOUBAO_MAX_CONCURRENCY` 设置，Hy 翻译单元并发由 `HY_MAX_CONCURRENCY` 设置（1–6，默认 6）；Hy 与 Doubao 各有一个同一 isolate 内共享的节流器，控制在途上限与 429 退避（Hy 另有 100 ms 起步间隔和短文本缓存）。`/health` 只检查 Worker 进程，不验证这些上游服务可用性。

## 错误与重试

错误采用 OpenAI 风格 JSON 信封，包含 `error.code`；Worker 响应附带 `x-request-id`。常见状态码：`400` 请求、语言或功能不受支持；`401` API Key 错误；`404` 未知路径/模型；`405` 方法不支持；`413` 请求超限；`429` 上游限流；`499` 请求取消；`502` 上游错误；`503` Worker 配置错误；`504` 请求超时。

网络失败与上游 5xx 最多重试一次。Hy 遇到 401/403 时会重新匿名登录并重试一次；Hy 的 429 由节流器退避重试最多 3 次，仍失败则返回 429 并带 `Retry-After`；Doubao 的普通 429 同样退避重试最多 2 次，其风控配额码（`upstream_quota_exceeded`）不重试。Worker 会在 API 响应中提供 CORS 头，预检允许 `authorization`、`content-type`、`x-api-key`、`x-doubao-target-lang`、`x-doubao-scene`、`x-doubao-context-mode`，并暴露 `retry-after` 与 `x-request-id`。

| 现象 | 优先检查 |
| --- | --- |
| `401` | `Authorization: Bearer` 或 `x-api-key` 与当前 Worker 的 `API_KEY` 是否一致；它不是上游 Cookie |
| `503 configuration_error` | 当前部署名的 Key 是否满足格式；使用 Doubao 时 Cookie 是否存在；新部署不自动复制旧 Secret |
| `400` / `404` / `405` | Chat Completions 路径、POST 方法、模型与目标语言；客户端 Base URL 只保留一层 `/v1` |
| `413` | 同时检查请求字节、总字符、单元和批次表；按限额拆分后再提交 |
| `429` / `502` / `504` | 降低并发/频率，检查上游状态及 Cookie；避免无限重试，保留脱敏 `error.code`、`x-request-id` |
| `/health` 成功但译文失败 | 健康检查不验证上游；分别用 Hy 与已配置 Cookie 的 Doubao 发无敏感信息的短文本测试 |
| SSE 首段等待较长 / `499` | SSE 需等翻译完成；检查客户端超时与取消，不将其当作实时流 |

### 上线与隐私检查

- 用 Secret 保存 `API_KEY` / Cookie，勿提交 `.dev.vars`、导出凭据或敏感原文；Key 不放 URL。
- 限制使用者、频率和额度，监控 Cloudflare 与上游费用；CORS 不是访问控制。
- 正文会发送至上游。核查客户端、代理、Cloudflare、上游的数据处理与日志策略，按需脱敏并设置保留期。
- 升级切流时保留现有服务与回滚配置，分别验证目标 Worker 的 Secrets、vars、routes、自定义域名，再切换流量。

完整上线、迁移与排障流程见[运维指南](../docs/OPERATIONS.md)。

## 开发、测试与生成文件

```sh
# 根目录插件单元/集成测试
npm test

# Worker 包目录：构建并运行 Worker 回归测试
cd worker
npm run build

# 单独运行回归测试，或校验生成包与当前源码完全一致
npm test
npm run check
```

`worker/worker.js` 是生成产物：`worker/scripts/build.mjs` 从 `worker/src/worker-entry.mjs` 与根目录共享 `src/` 打包成单文件 ES module。不要手工编辑生成文件；修改任一共享源码后重新构建。`npm run build` 会生成文件、执行 Node 语法检查、运行 `test-hardening.mjs` 回归测试，并检查 Worker 包大小；`npm run check` 不写文件，只验证生成产物与当前源码一致。`npm run dev` 启动 Wrangler 本地开发服务。目录分工与维护检查见[开发指南](../docs/DEVELOPMENT.md)。

## 免责声明摘要

译栈是独立开源、非官方的学习、研究与集成工具；第三方名称与商标不代表隶属、官方支持或背书，接口兼容也不替代上游 API 使用授权。请遵守适用规则、上游条款、访问权限与配额，勿滥用服务。第三方网页接口可能随时变化，本项目无可用性或 SLA 承诺。待翻译正文会发往所选上游；部署者须自行管理 Cloudflare 等处理方、访问权限、数据处理与日志保留，并保护 Cookie、匿名 token 和服务密钥，勿提交凭据或敏感文本。费用、账号限流和部署运营由部署者负责。译文可能错漏、字幕对齐近似，重要或专业用途须人工复核。

MIT 的“按现状”担保与责任限制仅在适用法律允许范围内适用，不排除强制性权利，也不替代 [LICENSE](../LICENSE) 与 [NOTICE](../NOTICE)。部署前请阅读[完整中文免责声明](../DISCLAIMER.md) / [English disclaimer](../DISCLAIMER.en.md)。报告安全问题时，先以不含敏感信息的方式联系维护者，确认私密渠道后再提供脱敏复现材料。

## 致谢与许可

- 豆包翻译内核源自 [mu-zi-lee/magpie-doubao-translate](https://github.com/mu-zi-lee/magpie-doubao-translate)；本 Worker 形态由本仓库实现。
- 插件协议生态参考 [yetone/magpie](https://github.com/yetone/magpie)。
- Hy 实现参考 [cdredfox/magpie-hy-translate](https://github.com/cdredfox/magpie-hy-translate)；署名见根目录 [NOTICE](../NOTICE)。

本项目以 [MIT 许可证](../LICENSE) 发布。
