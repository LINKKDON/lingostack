<div align="center">

# 译栈 · LingoStack · Cloudflare Worker

*一栈连接，多语相通。*

**把豆包和腾讯 Hy 翻译接入 OpenAI Chat Completions，部署在 Cloudflare 上。**

[简体中文](README.md) · [English](README.en.md) · [项目中文说明](../README.md) · [Project English guide](../README.en.md)

</div>

---

## 导航

[功能与接口](#功能与接口) · [部署](#部署) · [升级切流](#部署配置与升级切流) · [配置](#配置变量) · [调用示例](#调用示例) · [限制](#请求限制) · [排障](#错误与重试) · [开发](#开发测试与生成文件) · [免责声明](#免责声明摘要)

完整指南：[API 与配置](../docs/API.md) · [部署与运维](../docs/OPERATIONS.md) · [架构与开发](../docs/DEVELOPMENT.md)。

## 功能与接口

`worker/` 是本仓库的 Cloudflare Worker 部署形态，共用根目录 `src/` 的翻译内核。它只实现纯文本翻译的 OpenAI `POST /v1/chat/completions`，不实现 Responses 或 Anthropic Messages。

适合需要独立 HTTP 入口、由 OpenAI 兼容客户端访问的场景。如果只在 magpie 里使用，优先看[根目录的插件安装说明](../README.md#magpie-插件)：登录由宿主管理，不需要额外部署 Worker。Worker 不是通用聊天模型，也不替代上游的使用许可。

| 路径 | 用途 | 认证 |
| --- | --- | --- |
| `GET /health` | 返回 Worker 进程的健康状态 | 不需要 Key |
| `GET /v1/models` | 列出 3 个豆包模型和 `hy-translation` | 需要 Key |
| `POST /v1/chat/completions` | JSON 或兼容 SSE 翻译 | 需要 Key |
| `OPTIONS` | CORS 预检 | 不需要 Key |

- 豆包模型：`doubao-translation`、`volcengine-translate`、`microsoft-translator`。默认模型是 **Doubao Translation**（`doubao-translation`），`doubao-ai` 是兼容别名。
- Hy 模型：`hy-translation`，旧名 `hy` 仍被接受。Hy 使用匿名设备身份，没有用户账号；只用 Hy 时不需要配置豆包 Cookie。
- 语言映射离线覆盖 Read Frog 的 180 个标签（去重后 178 个代码）；Hy 的目标语言表有 38 个代码。映射覆盖不等于上游模型对每种语言都可用或质量有保证。
- 只翻译最后一条纯文本 `user` 消息。`system` / `developer` 消息可以用来推断目标语言；也可以用 `target_lang` 或 `x-doubao-target-lang` 直接指定。
- 分段边界和独占行 `%%` 由本地重组；`default` 模式还在本地保留空行和行间换行，字幕 cue 内的换行会发往上游，译文里能否保真取决于上游。`x-doubao-context-mode` 可选 `default`、`subtitle`、`subtitle-context`：后两种的字幕分段与上下文拼接只作用于豆包，Hy 不使用这个头，也不做 subtitle-context 的句子拼接。
- `stream: true` 返回兼容 SSE，但要等整段翻译结束后才发送，不是逐字实时翻译；响应里的 usage 为 0。
- Worker 只校验一部分不支持的字段，比 magpie 插件的 Chat Completions 字段校验窄。服务只处理文本，不提供工具、多模态、推理或结构化生成。

## 部署

需要 Node.js 24 或更新版本和 npm。在仓库根目录执行：

```sh
cd worker
npm ci

# 客户端 API Key：至少 16 个字符，不含空白
npx wrangler secret put API_KEY

# 只有提供豆包翻译时才需要，填本人 Cookie；仅 Hy 不需要
npx wrangler secret put DOUBAO_SESSION_ID

npm run build
npm run deploy
```

本地开发时，把变量写进 `.dev.vars`（不要提交这个文件），或复制 `.dev.vars.example` 后取消注释需要的项，然后运行：

```sh
npm run dev
```

- `API_KEY` 对 `/v1/chat/completions` 和 `/v1/models` 都是必需的。客户端可以发 `Authorization: Bearer <API_KEY>`，也接受 `x-api-key`；两者都给时 Bearer 优先。`API_KEY` 缺失或格式不对时 Worker 返回配置错误，Key 不匹配返回 401。
- `DOUBAO_SESSION_ID` 可以填 `sessionid` 值、完整 Cookie Header 或浏览器导出的 Cookie JSON，只需要 `sessionid` 或 `sessionid_ss`。旧变量 `DOUBAO_COOKIE` 仍作为兼容回退。
- Cloudflare 配置见 [`wrangler.jsonc`](wrangler.jsonc)。部署凭证请用加密 Secret，不要写进仓库里的配置文件。

## 部署配置与升级切流

译栈的 Worker 包名是 `lingostack-worker`，[`wrangler.jsonc`](wrangler.jsonc) 里的 `name` 是 `lingostack`。Wrangler 按配置里的 `name` 定位部署目标，所以升级现有服务之前，先确认这个值就是你要更新的那个 Worker。

如果 `name` 和现有服务不同，它就是一个独立的部署目标：不会自动复制配置，也不会删除原来的服务。启用 `workers.dev` 时，`lingostack` 的地址是 `https://lingostack.<subdomain>.workers.dev`，规则见 [Cloudflare 官方 workers.dev 文档](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/)。

1. 保留现有 Worker 和客户端配置，记录当前地址、Secrets 名称、vars、routes、自定义域名和其他绑定；备份配置时不要把明文凭据提交到仓库。
2. 给独立的部署目标单独设置需要的 Secrets（如 `API_KEY`、`DOUBAO_SESSION_ID`）和 vars，逐项核对 routes、自定义域名和其他绑定。改本地的 `name` 不会复制 Secrets 或线上配置；路由和域名的切换要单独安排。
3. 先在目标地址上测试鉴权、`/v1/models`、实际翻译和客户端兼容性，再按计划切换客户端的 Base URL 或路由，同时核对客户端用的模型 ID 和凭据变量。
4. 切换后观察错误、限流和费用，保留回滚配置和原服务，确认目标服务稳定之后，再自行决定什么时候停用原服务。

修改仓库里的配置本身不会执行部署、搬动线上配置或删除服务。

## 配置变量

| 变量 | 必需 | 默认值 / 说明 |
| --- | --- | --- |
| `API_KEY` | 是 | 客户端认证密钥；至少 16 个字符且不能含空白 |
| `DOUBAO_SESSION_ID` | 仅豆包 | 豆包 Cookie；也可用兼容变量 `DOUBAO_COOKIE` |
| `DOUBAO_DEFAULT_TARGET_LANG` | 否 | `zh`，豆包默认目标语言 |
| `DOUBAO_DEFAULT_SCENE` | 否 | `2`，豆包场景，范围 1–6 |
| `DOUBAO_MAX_CONCURRENCY` | 否 | `4`，豆包批次并发，范围 1–4 |
| `HY_MAX_CONCURRENCY` | 否 | `6`，Hy 翻译单元并发，范围 1–8 |
| `HY_DEFAULT_TARGET_LANG` | 否 | Hy 默认目标语言为 `zh`；未设置时 Hy 不继承豆包的语言变量 |

`wrangler.jsonc` 的 `vars` 里已经写了 `DOUBAO_DEFAULT_TARGET_LANG`、`DOUBAO_DEFAULT_SCENE`、`DOUBAO_MAX_CONCURRENCY` 和 `HY_MAX_CONCURRENCY` 的默认值。并发变量设成范围之外的值时返回 `503 configuration_error`，不会被悄悄修正。

单个请求的豆包场景用 `x-doubao-scene` 设置，否则读 `DOUBAO_DEFAULT_SCENE`；Worker 不读正文里的 `doubao_scene`。`API_KEY` 缺失或无效、豆包 Cookie 缺失，都会返回 `503 configuration_error`；实际用到的默认目标语言无效则返回 `400`。Hy 的目标语言先看请求里的显式值，其次是提示 / 上下文，最后回退到 `HY_DEFAULT_TARGET_LANG` 或 `zh`；显式给出不支持的 Hy 语言时返回 `400`，并列出可用代码。

## 调用示例

把 `WORKER_URL` 设成部署输出里的源地址（例如 `https://lingostack.<subdomain>.workers.dev`，不含 `/v1`），客户端 Key 放在受保护的环境变量 `API_KEY` 里。先查进程和模型列表，再发实际的翻译请求；前两项成功并不代表上游翻译可用：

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

把模型换成 `doubao-translation` 就用豆包（需要配置 Cookie）。通用 OpenAI 客户端把 Base URL 设成 `https://<worker-host>/v1`，API Key 填 `API_KEY` 即可。

### 豆包字幕与兼容 SSE

```sh
curl -N "$WORKER_URL/v1/chat/completions" \
  -H "Authorization: Bearer $API_KEY" \
  -H 'Content-Type: application/json' \
  -H 'x-doubao-context-mode: subtitle' \
  -d '{"model":"doubao-translation","target_lang":"zh","messages":[{"role":"user","content":"Hello.\n%%\nHow are you?"}],"stream":true,"stream_options":{"include_usage":true}}'
```

`%%` 必须独占一行。`subtitle` 会把包含 cue 内换行和空行的正文交给上游，不保证译文逐行原样保留；`subtitle-context` 另外做豆包的句子拼接和近似回填。Hy 忽略这个模式头，只做非空行翻译。JSON 译文在 `choices[0].message.content`；SSE 在翻译就绪后发送，以 `data: [DONE]` 结束，usage 是兼容用的 0。

目标语言在有效设置下的优先级：正文 `target_lang` → `x-doubao-target-lang` → user 首行的翻译指令 → `system` / `developer` 提示 → 对应供应商的默认值。请显式传语言码，不要依赖模糊的提示，也不要用空字符串去选默认值。Hy 区分粤语 `yue` 和繁体中文 `zh-TR`。完整的字段、语言规则和外壳差异见 [API 指南](../docs/API.md)。

## 请求限制

字符数按 JavaScript 字符串长度（UTF-16 code units）计算；HTTP 正文上限另按字节计算。Worker 的 256 KiB 正文上限为 20,000 字符的输入和 JSON 包装留出了空间，输入仍受下面的字符、单元和批次限制。

| 限制 | Doubao | Hy |
| --- | ---: | ---: |
| HTTP 请求体 | 256 KiB | 256 KiB |
| 正文字符总长 | 20,000 | 40,000 |
| 单翻译单元 | 10,000 | 10,000 |
| 翻译单元数 | 最多 200 | 最多 200（分 4 批，每批最多 50） |
| 上游批次 | 最多 4；每批 ≤ 50 单元且 ≤ 10,000 字符 | 最多 4；每批 ≤ 50 单元且 ≤ 10,000 字符 |
| 上游单次响应原始字节 | 512 KiB | 512 KiB |
| 最终译文 UTF-8 字节 | 256 KiB | 256 KiB |

超出请求、正文、单元或批次限制时返回 `413 request_too_large`。Hy 上游每次只接收一个非空行单元；Hy 的 `%%` 和空行由本地代码保留，不会把相邻的字幕句子拼接后送往上游。豆包字幕模式里只有 cue 边界留在本地，cue 内的换行和空行会发往上游。豆包 `subtitle-context` 的拼接在 800 字符处收束。

**超时**：单次翻译调用 45 秒，整次翻译 90 秒；Hy 匿名登录另有 10 秒期限。

**并发与限流**：豆包的批次并发由 `DOUBAO_MAX_CONCURRENCY` 设置，Hy 的翻译单元并发由 `HY_MAX_CONCURRENCY` 设置（1–8，默认 6）。每个供应商在同一个 isolate 内各有一个共用的限流器，控制在途数量和 429 退避：Hy 的在途上限是 8，另有 100 ms 的起步间隔；豆包的在途上限是 4。多个请求同时到达时，它们共用这些上限。

**短文本缓存**：不超过 1,000 字符的单元，同一请求里相同的文本只发一次，并在 isolate 内存里缓存 30 分钟（每个供应商最多 1,000 条），不落盘。

`/health` 只检查 Worker 进程，不验证上游服务可用。

## 错误与重试

错误使用 OpenAI 风格的 JSON 信封，带 `error.code`，Worker 响应带 `x-request-id`。常见状态码：`400` 请求、语言或功能不受支持；`401` API Key 错误；`404` 未知路径或模型；`405` 方法不支持；`413` 请求超限；`429` 上游限流；`499` 请求被取消；`502` 上游错误；`503` Worker 配置错误；`504` 请求超时。

- 网络失败和上游 5xx 最多重试一次。
- Hy 遇到 401/403 时重新匿名登录并重试一次；Hy 的 429 由限流器退避重试最多 3 次，仍失败则返回 429 并带 `Retry-After`。
- 豆包的普通 429 同样退避重试最多 2 次；风控配额码（`upstream_quota_exceeded`）不重试。
- Worker 的 API 响应带 CORS 头，预检允许 `authorization`、`content-type`、`x-api-key`、`x-doubao-target-lang`、`x-doubao-scene`、`x-doubao-context-mode`，并暴露 `retry-after` 和 `x-request-id`。

| 现象 | 优先检查 |
| --- | --- |
| `401` | `Authorization: Bearer` 或 `x-api-key` 是否与当前 Worker 的 `API_KEY` 一致；它不是上游 Cookie |
| `503 configuration_error` | 当前部署的 Key 是否满足格式；用豆包时 Cookie 是否存在；并发变量是否在范围内；新的部署目标不会自动复制旧 Secret |
| `400` / `404` / `405` | Chat Completions 路径、POST 方法、模型和目标语言；客户端的 Base URL 只保留一层 `/v1` |
| `413` | 同时检查请求字节、总字符、单元和批次表；按限额拆分后再提交 |
| `429` / `502` / `504` | 降低并发和频率，检查上游状态和 Cookie；避免无限重试，保留脱敏后的 `error.code` 和 `x-request-id` |
| `/health` 成功但译文失败 | 健康检查不验证上游；分别用 Hy 和已配置 Cookie 的豆包发不含敏感信息的短文本测试 |
| SSE 首段等待很久 / `499` | SSE 要等翻译完成才发；`499` 表示调用方在响应前断开，检查调用方的超时和取消逻辑，不要把它当成实时流 |

### 上线与隐私检查

- 用 Secret 保存 `API_KEY` 和 Cookie，不要提交 `.dev.vars`、导出的凭据或敏感原文；Key 不要放进 URL。
- 限制使用者、频率和额度，监控 Cloudflare 和上游的费用；CORS 不是访问控制。
- 正文会发往上游。核对客户端、代理、Cloudflare 和上游的数据处理与日志策略，按需要脱敏并设置保留期。
- 升级切流时保留现有服务和回滚配置，分别验证目标 Worker 的 Secrets、vars、routes 和自定义域名，再切换流量。

完整的上线、迁移和排障流程见[运维指南](../docs/OPERATIONS.md)。

## 开发、测试与生成文件

```sh
# 根目录：插件单元 / 集成测试
npm test

# Worker 目录：构建并运行 Worker 回归测试
cd worker
npm run build

# 单独运行回归测试，或校验生成包与当前源码完全一致
npm test
npm run check
```

`worker/worker.js` 是生成产物：`worker/scripts/build.mjs` 把 `worker/src/worker-entry.mjs` 和根目录共用的 `src/` 打包成单文件 ES module。不要手工编辑它，改了任何共享源码都要重新构建。`npm run build` 会生成文件、做 Node 语法检查、运行 `test-hardening.mjs` 回归测试，并检查体积上限（50,000 字节）；`npm run check` 不写文件，只验证生成产物与当前源码一致。`npm run dev` 启动 Wrangler 本地开发服务。目录分工和维护检查见[开发指南](../docs/DEVELOPMENT.md)。

## 免责声明摘要

译栈是独立开源、非官方的学习、研究与集成工具；第三方名称和商标不代表隶属、官方支持或背书，接口兼容也不替代上游 API 的使用授权。请遵守适用规则、上游条款、访问权限和配额，不要滥用服务。第三方网页接口可能随时变化，本项目没有可用性或 SLA 承诺。待翻译的正文会发往所选上游；部署者须自行管理 Cloudflare 等处理方、访问权限、数据处理和日志保留，并保护 Cookie、匿名 token 和服务密钥，不要提交凭据或敏感文本。费用、账号限流和部署运营由部署者负责。译文可能有错漏、字幕对齐是近似处理，重要或专业用途必须人工复核。

MIT 的「按现状」担保与责任限制仅在适用法律允许的范围内适用，不排除强制性权利，也不替代 [LICENSE](../LICENSE) 与 [NOTICE](../NOTICE)。部署前请阅读[完整中文免责声明](../DISCLAIMER.md) / [English disclaimer](../DISCLAIMER.en.md)。报告安全问题时，先以不含敏感信息的方式联系维护者，确认私密渠道后再提供脱敏的复现材料。

## 致谢与许可

- 豆包翻译内核源自 [mu-zi-lee/magpie-doubao-translate](https://github.com/mu-zi-lee/magpie-doubao-translate)；本 Worker 形态由本仓库实现。
- 插件协议生态参考 [yetone/magpie](https://github.com/yetone/magpie)。
- Hy 实现参考 [cdredfox/magpie-hy-translate](https://github.com/cdredfox/magpie-hy-translate)；署名见根目录 [NOTICE](../NOTICE)。

本项目以 [MIT 许可证](../LICENSE) 发布。
