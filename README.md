<div align="center">

<img src="./assets/icon.svg" width="96" height="96" alt="magpie-translate">

# magpie-translate

**豆包网页翻译与腾讯 Hy 翻译：共享内核，提供 magpie 插件和 Cloudflare Worker。**

[![Node.js](https://img.shields.io/badge/Node.js-24-339933?style=flat-square&logo=nodedotjs&logoColor=white)](https://nodejs.org/) [![CI](https://github.com/LINKKDON/magpie-translate/actions/workflows/ci.yml/badge.svg)](https://github.com/LINKKDON/magpie-translate/actions/workflows/ci.yml) [![License](https://img.shields.io/badge/license-MIT-blue?style=flat-square)](./LICENSE)

[English](README.en.md) · [Worker 中文说明](worker/README.md) · [Worker English guide](worker/README.en.md)

</div>

---

## 项目简介

本项目把豆包与腾讯 Hy 的翻译服务接入 **OpenAI Chat Completions**，只提供纯文本翻译。根目录是 magpie 插件；`worker/` 是可独立部署的 Cloudflare Worker。两种形态共用 `src/` 中的协议适配、语言处理、拆分回填和上游内核。

| Provider | 模型 | 登录凭证 |
| --- | --- | --- |
| `doubao-translation` | `doubao-ai-translation`、`volcengine-translate`、`microsoft-translator` | 豆包 Cookie（`sessionid` 或 `sessionid_ss`） |
| `txhy-translate` | `hy-translation` | 插件匿名登录生成的 `deviceId`；无需用户账号 |

豆包默认模型为 `doubao-ai-translation`，旧模型名 `doubao-ai` 仍可用。Hy 也接受旧名 `hy`。Hy 映射支持 38 个目标语言码；豆包语言映射通过 Read Frog 的 180 个语言标签（去重为 178 个代码）离线测试，这不代表各上游模型对所有语言的质量或可用性保证。显式语言与模型无效时返回错误；提示中未识别出的语言可回退到默认目标语言。

## 支持范围与行为

- 仅支持 `POST /v1/chat/completions`；Worker 另提供 `GET /v1/models`、`GET /health` 和 CORS 预检。Responses、Anthropic Messages 等其他协议不是本项目接口。
- 只翻译最后一条 `user` 消息中的纯文本。`system` / `developer` 内容仅用于推断目标语言；工具、多模态输入、推理和结构化输出等能力不由翻译服务实现。插件会对不支持的 Chat Completions 字段作校验；Worker 外壳执行较窄的字段校验。
- 支持 JSON 和 SSE 格式响应；`stream: true` 是兼容性 SSE：上游完成整段翻译后再发送，不是逐字实时翻译。token 用量报告为 0。
- `default` 按非空行拆分；`subtitle` 把独立一行的 `%%` 作为字幕边界并保留 cue 内换行。`subtitle-context` 的句子拼接仅由豆包路径实现；Hy 固定按非空行拆分，忽略 context-mode 头，不做这项上下文拼接。
- `%%`、空行、换行及单元顺序由本地拆分与回填逻辑维护，不依赖模型复述分隔符。Hy 的上游每次只接收一个翻译单元。

## 快速开始

### magpie 插件

1. 在 magpie → Settings → Plugins 中添加 `github:LINKKDON/magpie-translate`。
2. 豆包选择 **Import Doubao Cookie** 并导入本人会话 Cookie；Hy 登录框留空后直接回车，完成匿名登录。
3. 选择 `doubao-ai-translation` 或 `hy-translation` 使用。插件由宿主提供凭证管理，不需要 Worker API Key。

### Cloudflare Worker

```sh
cd worker
npm ci
# 按部署配置设置 API_KEY；仅使用 Hy 时不需要豆包 Cookie
npx wrangler secret put API_KEY
npx wrangler secret put DOUBAO_SESSION_ID  # 使用豆包时需要
npm run build
npm run deploy
```

Worker 部署与变量说明见 [Worker 中文说明](worker/README.md) / [Worker English guide](worker/README.en.md)。

## 限制

字符数按 JavaScript 字符串长度（UTF-16 code units）计算。插件和 Worker 的请求体字节上限不同；Worker 的 256 KiB 输入上限可容纳 20,000 字符正文及 JSON 包装。请求仍须满足对应供应商的字符、单元与批次限制。

| 限制 | magpie 插件 | Cloudflare Worker |
| --- | ---: | ---: |
| HTTP 请求体 | 2 MiB | 256 KiB |
| 豆包正文总长 | 20,000 字符 | 20,000 字符 |
| Hy 正文总长 | 40,000 字符 | 40,000 字符 |
| 单翻译单元 | 10,000 字符 | 10,000 字符 |
| 豆包翻译单元数 | 200 | 200 |
| 豆包批次 | 最多 4 批；每批 ≤ 50 单元且 ≤ 10,000 字符 | 最多 4 批；每批 ≤ 50 单元且 ≤ 10,000 字符 |
| Hy 上游单次原始响应 | 512 KiB | 512 KiB |
| Hy 最终译文（UTF-8） | 256 KiB | 256 KiB |
| 豆包最终译文（UTF-8） | 未设此字节上限 | 256 KiB |

超过请求正文、字符、单元或批次限制时返回 `413 request_too_large`。超出 Worker 的译文字节上限时返回上游响应错误。字幕句子拼接收束阈值为 800 字符，达到阈值时结束当前拼接组。Hy 同样限制为最多 4 批、每批最多 50 单元且不超过 10,000 字符；顺序装箱可能在总字符量达到上限前用完批次。

## 认证与配置

### 插件选项

以下是包级 `rawOptions` 配置，默认值见根 `package.json` 的 `magpie.options`。这些数字配置不是宿主认证选项选择器（该选择器只支持布尔开关）；Hy 使用独立的 `hy*` 数值键。

| 选项 | 默认值 | 说明 |
| --- | ---: | --- |
| `targetLang` | `zh` | 默认目标语言 |
| `scene` | `2` | 豆包场景，范围 1–6 |
| `maxConcurrency` | `4` | 豆包批次并发，范围 1–4 |
| `requestTimeoutMs` / `totalTimeoutMs` | `45000` / `180000` | 豆包单批 / 整体超时（毫秒） |
| `authTimeoutMs` | `10000` | 豆包登录检查超时（毫秒） |
| `maxRetries` | `1` | 豆包 5xx / 网络错误重试次数 |
| `hyMaxConcurrency` | `4` | Hy 单元并发，范围 1–16 |
| `hyRequestTimeoutMs` / `hyTotalTimeoutMs` | `60000` / `300000` | Hy 单元 / 整体超时（毫秒） |
| `hyTargetLang` | `zh` | Hy 默认目标语言；未设置时也读取 `targetLang` |

插件中的豆包 Cookie 由 magpie 管理。只需 `sessionid` 或 `sessionid_ss`；可导入 Cookie 值、完整 Cookie Header 或浏览器导出的 Cookie JSON。Hy 使用匿名 `deviceId` 登录，无需账号凭证；登录有独立的 10 秒期限，不使用翻译单元的 60 秒超时。

### Worker 环境变量

| 变量 | 必需 | 默认 / 用途 |
| --- | --- | --- |
| `API_KEY` | 是 | 客户端 Bearer Key；至少 16 个字符且不含空白；也接受 `x-api-key` |
| `DOUBAO_SESSION_ID` | 豆包必需 | `sessionid` 值、Cookie Header 或 Cookie JSON；旧名 `DOUBAO_COOKIE` 仍兼容 |
| `DOUBAO_DEFAULT_TARGET_LANG` | 否 | `zh` |
| `DOUBAO_DEFAULT_SCENE` | 否 | `2`，范围 1–6 |
| `DOUBAO_MAX_CONCURRENCY` | 否 | `4`，范围 1–4 |
| `HY_DEFAULT_TARGET_LANG` | 否 | `zh`，Hy 的独立目标语言默认值，不继承 Doubao 语言变量 |

`API_KEY` 对 `/v1/chat/completions` 和 `/v1/models` 都必需。只使用 Hy 时可不设置豆包 Cookie；Hy 仍须通过 Worker API Key 认证。默认环境变量见 `worker/wrangler.jsonc` 与 `worker/.dev.vars.example`。

## 错误处理

错误使用 OpenAI 风格 JSON 信封，包含稳定的 `error.code`。常见状态：`400` 请求或能力不支持、目标语言无效；`401` 凭证失效或 Worker API Key 错误；`404` 模型或路径不存在；`413` 超限；`429` 上游限流；`499` 客户端取消；`502` 上游错误；`503` Worker 配置错误；`504` 上游超时。插件会在凭证过期时附带 `X-Magpie-Sign-In: expired`。豆包 5xx / 网络错误默认重试一次，Worker 固定一次；Hy 网络错误 / 5xx 重试一次，401/403 时重新匿名登录一次，429 不重试。Worker 错误响应带 `x-request-id`。

## 开发与测试

需要 Node.js 24 或更新版本。

```sh
# 根目录：插件测试
npm test

# 根目录：构建 Worker，或检查生成文件是否与源码同步
npm run build:worker
npm --prefix worker run check

# Worker 回归测试；完整 build 还包括语法检查与体积检查
npm run test:worker
npm --prefix worker run build
```

`worker/worker.js` 是由 `worker/scripts/build.mjs` 根据 Worker 外壳和根目录 `src/` 打包生成的文件，不要手工编辑。在根目录执行 `npm --prefix worker run build` 会生成它、进行语法检查、运行 Worker 回归测试并检查文件大小；修改共享源码后重新构建。Worker 本地开发：`npm --prefix worker run dev`。

## 致谢与许可

- 豆包翻译内核源自 [mu-zi-lee/magpie-doubao-translate](https://github.com/mu-zi-lee/magpie-doubao-translate)；Worker 形态由本仓库实现。
- 协议与插件生态参考 [yetone/magpie](https://github.com/yetone/magpie)。
- Hy 实现参考 [cdredfox/magpie-hy-translate](https://github.com/cdredfox/magpie-hy-translate)，署名见 [NOTICE](NOTICE)。

本项目以 [MIT 许可证](LICENSE) 发布。
