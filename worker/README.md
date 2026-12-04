<div align="center">

# magpie-translate · Cloudflare Worker

**把豆包和腾讯 Hy 翻译服务接入 OpenAI Chat Completions。**

[简体中文](README.md) · [English](README.en.md) · [项目中文说明](../README.md) · [Project English guide](../README.en.md)

</div>

---

## 功能与接口

`worker/` 是本仓库提供的 Cloudflare Worker 部署形态，共享根目录 `src/` 中的翻译内核。它只实现纯文本翻译的 OpenAI `POST /v1/chat/completions`；不实现 Responses 或 Anthropic Messages。

| 路径 | 用途 | 认证 |
| --- | --- | --- |
| `GET /health` | 返回 Worker 进程健康状态 | 无需 Key |
| `GET /v1/models` | 列出 3 个 Doubao 模型和 `hy-translation` | 需要 Key |
| `POST /v1/chat/completions` | JSON 或兼容 SSE 翻译 | 需要 Key |
| `OPTIONS` | CORS 预检 | 无需 Key |

Doubao 模型为 `doubao-ai-translation`、`volcengine-translate`、`microsoft-translator`；默认 `doubao-ai-translation`，`doubao-ai` 是兼容别名。Hy 模型为 `hy-translation`，旧名 `hy` 仍接受。Hy 使用匿名设备身份，无用户账号；仅使用 Hy 时不需要配置豆包 Cookie。

语言映射离线覆盖 Read Frog 的 180 个标签（178 个去重代码）；Hy 目标语言表有 38 个代码。映射覆盖不代表各上游模型对全部语言的可用性或质量保证。

请求只翻译最后一条纯文本 `user` 消息。`system` / `developer` 消息可用于推断目标语言；支持 `target_lang` 或 `x-doubao-target-lang` 指定目标语言。输入分段、换行和 `%%` 分隔符由本地重组。`x-doubao-context-mode` 可选 `default`、`subtitle`、`subtitle-context`；后两种字幕分段和上下文拼接仅作用于 Doubao，Hy 路径不使用该头，也不做 subtitle-context 拼接。`stream: true` 返回兼容 SSE，但需等整段翻译结束后才发送；不提供逐字实时翻译。响应 usage 为 0。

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

## 配置变量

| 变量 | 必需 | 默认值 / 说明 |
| --- | --- | --- |
| `API_KEY` | 是 | 客户端认证密钥；至少 16 个字符且不能含空白 |
| `DOUBAO_SESSION_ID` | 仅 Doubao | 豆包 Cookie；也可用兼容变量 `DOUBAO_COOKIE` |
| `DOUBAO_DEFAULT_TARGET_LANG` | 否 | `zh`，Doubao 默认目标语言 |
| `DOUBAO_DEFAULT_SCENE` | 否 | `2`，Doubao 场景，范围 1–6 |
| `DOUBAO_MAX_CONCURRENCY` | 否 | `4`，Doubao 批次并发，范围 1–4 |
| `HY_DEFAULT_TARGET_LANG` | 否 | Hy 默认目标语言为 `zh`；未设置时 Hy 不继承 Doubao 的语言变量 |

通过 `x-doubao-scene` 设置请求的 Doubao 场景，否则读取 `DOUBAO_DEFAULT_SCENE`；Worker 不读取正文中的 `doubao_scene`。缺失或无效的 `API_KEY`、缺失的 Doubao Cookie 返回 `503 configuration_error`；实际被选用的默认目标语言若无效，则返回 `400`。Hy 的目标语言优先使用请求显式值，其次是提示/上下文，最后回退到 `HY_DEFAULT_TARGET_LANG` 或 `zh`；不支持的显式 Hy 语言返回 `400` 并列出可用代码。

## 调用示例

```sh
curl "$WORKER_URL/v1/chat/completions" \
  -H "Authorization: Bearer $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"model":"hy-translation","target_lang":"zh","messages":[{"role":"user","content":"Hello world."}],"stream":false}'
```

把模型改成 `doubao-ai-translation` 即可使用 Doubao（需要配置 Cookie）。通用 OpenAI 客户端可将 Base URL 设为 `https://<worker-host>/v1`，API Key 填 `API_KEY`。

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

超出请求、正文、单元或批次限制时以 `413 request_too_large` 返回。Hy 上游每次只接收一个翻译单元；字幕模式的 `%%` 与空行会由本地代码保留，Hy 不会把相邻字幕句子拼接后送往上游。Doubao `subtitle-context` 的拼接收束阈值是 800 字符。

Worker 的单次翻译调用期限为 45 秒、整次翻译期限为 90 秒；Hy 匿名登录另有 10 秒期限。Doubao 批次并发由环境变量设置，Hy 翻译单元并发固定为 4。`/health` 只检查 Worker 进程，不验证这些上游服务可用性。

## 错误与重试

错误采用 OpenAI 风格 JSON 信封，包含 `error.code`；Worker 响应附带 `x-request-id`。常见状态码：`400` 请求、语言或功能不受支持；`401` API Key 错误；`404` 未知路径/模型；`405` 方法不支持；`413` 请求超限；`429` 上游限流；`499` 请求取消；`502` 上游错误；`503` Worker 配置错误；`504` 请求超时。

网络失败与上游 5xx 最多重试一次。Hy 遇到 401/403 时会重新匿名登录并重试一次；429 不重试。Worker 会在 API 响应中提供 CORS 头，预检允许 `authorization`、`content-type`、`x-api-key`、`x-doubao-target-lang`、`x-doubao-scene`、`x-doubao-context-mode`，并暴露 `retry-after` 与 `x-request-id`。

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

`worker/worker.js` 是生成产物：`worker/scripts/build.mjs` 从 `worker/src/worker-entry.mjs` 与根目录共享 `src/` 打包成单文件 ES module。不要手工编辑生成文件；修改任一共享源码后重新构建。`npm run build` 会生成文件、执行 Node 语法检查、运行 `test-hardening.mjs` 回归测试，并检查 Worker 包大小；`npm run check` 不写文件，只验证生成产物与当前源码一致。`npm run dev` 启动 Wrangler 本地开发服务。

## 致谢与许可

- 豆包翻译内核源自 [mu-zi-lee/magpie-doubao-translate](https://github.com/mu-zi-lee/magpie-doubao-translate)；本 Worker 形态由本仓库实现。
- 插件协议生态参考 [yetone/magpie](https://github.com/yetone/magpie)。
- Hy 实现参考 [cdredfox/magpie-hy-translate](https://github.com/cdredfox/magpie-hy-translate)；署名见根目录 [NOTICE](../NOTICE)。

本项目以 [MIT 许可证](../LICENSE) 发布。
