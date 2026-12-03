<div align="center">

# magpie-translate

豆包网页版 + 腾讯混元（Hy）翻译，一套源码两种形态：**magpie 插件**（装进宿主即用，无需部署）与 **Cloudflare Worker**（一个公网 OpenAI 兼容端点）。两种形态共用同一份 `src/` 内核，一个包注册两个供应商——豆包（Cookie 登录）与腾讯 Hy（匿名登录，直接回车即可，无需账号）。

OpenAI 兼容 · 纯文本 · 零依赖 · MIT

![Node](https://img.shields.io/badge/Node.js-24-339933?style=flat-square&logo=nodedotjs&logoColor=white)
![Tests](https://img.shields.io/badge/tests-230%20passing-2EA44F?style=flat-square)
![CI](https://github.com/LINKKDON/magpie-translate/actions/workflows/ci.yml/badge.svg)
![License](https://img.shields.io/badge/license-MIT-blue?style=flat-square)

</div>

## 两种形态

| 形态 | 位置 | 凭证 | 适合 |
| --- | --- | --- | --- |
| magpie 插件 | 仓库根目录 | 豆包 Cookie / Hy 匿名 | 本地划词、整页、字幕；不想要公网地址 |
| Cloudflare Worker | `worker/` 子目录 | `API_KEY`（自设） | 给别的客户端一个公网 OpenAI 兼容端点 |

`worker/worker.js` 由 `src/` 打包生成，**不要手改**；改完源码要重新 `node scripts/build.mjs`。Worker 与插件走同一套协议层、拆包与语言解析，差异只在鉴权与部署边界，详见 [worker/README.md](./worker/README.md)。

## 目录

[项目说明](#about) · [免责声明](#disclaimer) · [合规风险](#compliance) · [安装](#install) · [供应商](#providers) · [登录](#login) · [模型](#models) · [字幕翻译](#subtitles) · [插件选项](#options) · [Worker](#worker) · [伪装与稳定性](#disguise) · [限制](#limits) · [错误码](#errors) · [已知限制](#known-limits) · [开发与测试](#dev)

---

<a id="about"></a>

## 项目说明

宿主（magpie 或任意 OpenAI 客户端）发起 `/v1/chat/completions`，插件负责 `%%` 拆包、按 `model` 分派上游、按原顺序回填。零运行时依赖，`src/` 只 import 相对路径模块与 `node:` 内置模块（`node:crypto` 仅出现在宿主入口 `src/index.mjs`）。

| 适合 | 不适合 |
| --- | --- |
| 本地划词、整页翻译、字幕批量翻译 | 需要提示词控制、术语表或自定义风格 |
| 已在用 magpie、不想额外部署服务 | 多轮对话、function calling、真正的逐字流式 |
| 想要一个公网端点给第三方客户端 | 图片 / 音频输入 |

<a id="disclaimer"></a>

## 免责声明

- 第三方**非官方**项目，与豆包、字节跳动、腾讯及其关联公司无隶属或授权关系。
- 仅供个人学习、研究与自用，不得用于违反相关平台服务条款或法律法规的用途。
- 登录依赖你本人账号的 Cookie（`sessionid` 属敏感凭证），请勿公开、提交或分享；账号风险自负。
- 按 MIT 协议「现状」提供，不对可用性、准确性或任何直接、间接损失担保。

<a id="compliance"></a>

## 合规风险

- **账号授权 ≠ 接口授权**：能登录网页版，不代表获准批量调用翻译接口。
- **个人使用不自动免责**：仅自己使用也应遵守平台条款与限制。
- **不绕过平台限制**：本项目不做验证码绕过、风控规避或频率破解。
- **处理文本需有权限**：不要提交他人隐私或受版权保护的敏感数据。
- **商业或对外服务需单独评估**：用于商业或对外提供服务前请自行完成合规评估并取得授权。

免责声明与 MIT 协议均不能替代平台授权。

---

<a id="install"></a>

## 安装

### 插件形态

前置：magpie 已装好；豆包供应商需要一个已登录 <https://www.doubao.com> 的网页版账号，Hy 供应商不需要。

插件就在仓库**根目录**（`worker/` 不会被装进来），可直接从 git 安装（magpie → Settings → Plugins → 添加插件）：

```text
github:LINKKDON/magpie-translate
```

想锁定版本就加 `#` + commit SHA（`#` 后是 git ref，不是子目录）；仓库打过 tag 后也可写 `#v0.7.0`。

本地开发想即时生效，可 `git clone` 后用 `file://` 指向仓库根目录（例 `file:///home/you/magpie-translate`）。

### Worker 形态

见 [worker/README.md](./worker/README.md)：`wrangler deploy` 前设置 `API_KEY`，豆包另需 `DOUBAO_SESSION_ID`。

<a id="providers"></a>

## 供应商

同一个包导出两个插件函数，magpie 按函数引用分别注册：

| provider | 模型 | 凭证 | 说明 |
| --- | --- | --- | --- |
| `doubao-translation` | `doubao-ai-translation` 等三个 | 豆包 Cookie | 质量最好，支持字幕缝合与三种协议 |
| `txhy-translate` | `hy-translation` | 匿名 `deviceId` | 腾讯混元翻译，**无需账号**：登录时直接回车，插件自动申请匿名身份 |

两个 provider 在 magpie 的模型选择里是独立条目，注册与运行时状态各自独立；但两者在同一模块里，加载期共享同一个失败域——任何一方在注册时抛错，整个包都会被 magpie 记为加载失败，所以两边都不在构造期抛错。

Hy 的协议实现参考了 [magpie-hy-translate](https://github.com/cdredfox/magpie-hy-translate)（MIT），署名见 [NOTICE](./NOTICE)。若同时装了那个插件，两个 provider id 相同：magpie 的 `prefer` 机制决定哪个生效，GUI 会让你为同一供应商二选一。

<a id="login"></a>

## 登录

**豆包**：登录方式为 **Import Doubao Cookie**，不弹浏览器、不要 API Key。

1. 浏览器登录 <https://www.doubao.com>，`F12` → Application → Cookies → `https://www.doubao.com`
2. 复制 `sessionid` 那一行**后面的值**（不带 `sessionid=`；也可整条 Cookie header 或浏览器导出的 Cookie JSON）
3. magpie → Settings → Plugins → 豆包翻译 → 登录 → 粘贴

只需 `sessionid`（或 `sessionid_ss`）的值，其余 Cookie 可选。插件会去掉多余空白、按需补上 `sessionid=`，调用豆包账号信息接口校验会话，并**自动读取账号名**，无需手填。Cookie 只由 magpie 宿主保管，插件经 `getAuth()` 读取，绝不写进 `Authorization` 头；过期时响应带 `X-Magpie-Sign-In: expired`。

**腾讯 Hy**：点登录后弹出的输入框**直接回车**即可。插件向 `login/anon` 申请匿名身份（`deviceId` → `userId` + `token`），令牌提前 60 秒失效并自动重登；不需要手机号、邮箱或任何账号。

<a id="models"></a>

## 模型

| 模型 | 供应商 | 说明 |
| --- | --- | --- |
| `doubao-ai-translation` | 豆包 | 默认，豆包 AI 翻译，质量最好 |
| `volcengine-translate` | 豆包 | 火山引擎机翻 |
| `microsoft-translator` | 豆包 | 微软翻译 |
| `hy-translation` | 腾讯 Hy | 匿名混元翻译，单段上限 10,000 字符 |

豆包三个 id 统一小写，大小写不敏感；旧 id `doubao-ai` 与旧写法 `Doubao-AI-Translation` 仍可用。写错返回 `404 model_not_found` 并列出可用项。

Hy 只有 `hy-translation` 一个模型，接受 `txhy-translate/hy-translation` 这类带供应商前缀的写法；旧 id `hy` 仍可用（宿主缓存了改名前的模型列表时不会 404）。语言用上游的 38 个代码（繁体统一为 `zh-TR`，粤语 `yue`），其余语言返回 400 并列出可用项。

<a id="subtitles"></a>

## 字幕翻译

字幕的每一行（cue）是**显示**单位，不是语言单位：一个句子常被切成好几条 cue，例如

```
I told him that
%%
we should leave before
%%
the storm hits.
```

逐条送上游时每段都会丢掉主语或宾语，回来就是「我告诉他」/「我们应该在」/「暴风雨来袭时。」这种接不上的碎片——这是上游接口本身的限制（它只接受待译文本数组，没有上下文或提示词通道）。

插件用请求头 `x-doubao-context-mode` 选择切分方式：

| 模式 | 行为 |
| --- | --- |
| `default`（默认） | 每个非空行单独一条，适合网页整页/划词 |
| `subtitle` | 只有**独立一行的** `%%` 是边界，cue 内部换行原样保留；逐 cue 翻译 |
| `subtitle-context` | 在上面的基础上，**把被切碎的句子按句末标点重新缝合**，整句送上游翻译，再把译文按原 cue 边界摊回去显示 |

缝合有两点取舍：

- 译文必须能按 cue 数摊回：先尝试按换行对齐，对不上就按源 cue 的长度比例切分，切口尽量落在空白处，因此个别 cue 的断句位置可能和原文略有出入。
- `maxChars`（默认 800）会在累计字符数达到上限时强制断句，避免没有句号的长 cue 把整篇吞成一句。

最好的效果仍是**让一个 cue 就是一个完整句子**——那样缝合层无事可做，天然对齐。

Hy 供应商没有缝合层：上游一次只收一段文本，插件按单元并发（默认 4）逐段翻译，`%%` 只作为本地分隔符。

<a id="options"></a>

## 插件选项

magpie → Plugins 页 → 已安装插件那一行的 Options JSON 编辑器：

```json
{
  "targetLang": "zh",
  "scene": 2,
  "maxConcurrency": 4,
  "requestTimeoutMs": 45000,
  "totalTimeoutMs": 180000,
  "authTimeoutMs": 10000,
  "maxRetries": 1
}
```

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `targetLang` | `"zh"` | 识别不到目标语言时的兜底 |
| `scene` | `2` | 上游 `scene`（1–6） |
| `maxConcurrency` | `4` | 并发上限，取值 1–4；上限由 4 批的分批上限决定，填更大的值会回落到 4 |
| `requestTimeoutMs` | `45000` | 单批上游超时 |
| `totalTimeoutMs` | `180000` | 整个请求超时 |
| `authTimeoutMs` | `10000` | 登录校验超时 |
| `maxRetries` | `1` | 5xx / 网络异常重试次数 |

上面的键属于豆包。两个供应商共用一个包级选项对象（magpie 只把布尔开关按供应商隔离），所以 Hy 的数值选项带 `hy` 前缀，互不干扰：

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `hyMaxConcurrency` | `4` | Hy 单元级并发，取值 1–16；Hy 无批量接口，每个单元一次请求，并发是唯一的提速杠杆 |
| `hyRequestTimeoutMs` | `60000` | Hy 单段上游超时 |
| `hyTotalTimeoutMs` | `300000` | Hy 整个请求超时 |
| `hyTargetLang` | `"zh"` | Hy 兜底语言；也可直接写 `targetLang`，两家默认值相同 |

未写 `hy*` 键时 Hy 用自己的默认值（并发同为 4），不会继承豆包的其他数值。网络异常或上游 5xx 自动重试一次；401/403 换新匿名身份重试一次；429 与 400 不重试。

<a id="worker"></a>

## Worker

`worker/` 是一个独立的 Cloudflare Worker 包，`/v1/chat/completions` 按 `model` 分派：`hy-translation` 走 Hy，其余三个走豆包；`/v1/models` 一次列出四个模型。鉴权统一用自设的 `API_KEY`（`Authorization: Bearer`），豆包另需 `DOUBAO_SESSION_ID` 环境变量；Hy 在 Worker 里同样匿名登录，按 isolate 复用身份。

| 项 | Worker | 插件 |
| --- | --- | --- |
| HTTP 请求体 | 256 KiB | 2 MiB |
| 一次请求正文 | 40,000 字符（Hy）/ 20,000 字符（豆包） | 20,000 字符 |
| 单翻译单元 | 10,000 字符 | 10,000 字符 |
| 并发 | 4 | 4（可配） |
| 重试 | 1 次 | 1 次（可配） |

部署与变量说明见 [worker/README.md](./worker/README.md)。

<a id="disguise"></a>

## 伪装与稳定性

豆包这套接口是其**官方浏览器扩展**（v1.38.0）使用的内部翻译接口，并非公开 API。为降低被风控拦截的概率，插件在传输层对齐了扩展客户端：

- 每个上游请求都带扩展的固定查询参数（`aid=586864`、`device_platform=web`、`version=1.38.0`、`version_code=20800`、`tea_uuid`、`web_tab_id` 等，其中 `tea_uuid` / `web_tab_id` **每个请求重新生成**）和一套浏览器请求头（Chrome UA、`Origin`、`Referer: https://www.doubao.com/`、`Accept: text/event-stream`、`sec-fetch-*`、`agw-js-conv: str`），不会以 `User-Agent: node` 裸发。
- 上游按 `maxConcurrency`（默认 `4`）并发以保吞吐；频率过高时请自行调低。

Hy 侧固定 `x-source: pc_plugin` 与桌面浏览器 UA，身份是匿名 `deviceId`；插件按实例缓存身份，401/403 时重登一次。

频率过高、账号异常或出口 IP 被标记时仍可能被要求人工验证，请控制使用频率。

<a id="limits"></a>

## 限制

| 项 | 上限 |
| --- | --- |
| HTTP 请求体 | 2 MiB |
| 一次请求正文总量 | 20,000 字符 |
| 单个翻译单元 | 10,000 字符 |
| 一次请求翻译单元数 | 200 |
| 每批 | 50 条且 ≤ 10,000 字符 |

超限返回 `413 request_too_large`。

Hy 供应商按上游限制执行：单个翻译单元 ≤ 10,000 字符，超过直接 413（上游不会替你切分，硬切可能切断句子），建议按段落拆分；一次请求最多 40,000 字符、4 批。

<a id="errors"></a>

## 错误码

| 状态 | `code` | 含义 |
| --- | --- | --- |
| 400 | `invalid_request` | 请求不合法（未知路径、JSON 错、header 非法） |
| 400 | `unsupported_input` | 输入不是纯文本 |
| 400 | `empty_translation_input` | 待翻译正文为空 |
| 400 | `unsupported_feature` | 用了不支持的字段（tools / reasoning / n>1 / response_format） |
| 400 | `unsupported_target_language` | 语言码不认识 |
| 401 | `cookie_missing` | 还没登录（带 `X-Magpie-Sign-In: expired`） |
| 401 | `cookie_invalid` | Cookie 格式不对（缺 `sessionid` / `sessionid_ss`） |
| 401 | `upstream_auth_error` | 豆包登录已过期 |
| 404 | `model_not_found` | 模型名不在可选范围 |
| 413 | `request_too_large` | 超过限制 |
| 429 | `upstream_rate_limit` | 豆包限流，透传 `Retry-After` |
| 429 | `upstream_quota_exceeded` | 账号或匿名会话触发豆包风控配额 |
| 499 | `request_cancelled` | 客户端断开（`error.type` 同样是 `request_cancelled`） |
| 502 | `upstream_http_error` / `upstream_network_error` / `upstream_incomplete_result` / `upstream_stream_error` | 上游异常 |
| 503 | `configuration_error` | 插件配置错误 |
| 504 | `upstream_timeout` | 上游超时 |

腾讯 Hy 供应商另有（两种形态一致）：

| 状态 | `code` | 含义 |
| --- | --- | --- |
| 400 | `target_lang` | 目标语言未指定或不在 Hy 的 38 个码里（消息里列出全部可用码） |
| 400 | `upstream_rejected` | Hy 判定请求不合法 |
| 400 | `content_filtered` | Hy 拒绝翻译该内容 |
| 401 | `sign_in_expired` | 匿名令牌失效且重登后仍被拒（带 `X-Magpie-Sign-In: expired`） |
| 502 | `sign_in_failed` | 匿名登录失败（网络或上游 5xx） |
| 502 | `empty_translation` | 上游返回空译文 |
| 502 | `upstream_error` | 流里出现错误帧 |
| 502 | `upstream_bad_response` | 响应无法解析 |
| 429 | `upstream_rate_limited` | Hy 限流 |
| 504 | `upstream_timeout` | Hy 上游超时 |

<a id="known-limits"></a>

## 已知限制

- 只翻纯文本；自定义提示词、术语表、多轮对话、工具调用、结构化输出均不生效。
- 不支持图片 / 音频输入。
- 只翻最后一条 user 消息，历史消息仅用于推断目标语言。
- 流式为协议兼容的假流式（等完整译文后一次性下发）。
- `usage` 恒为 0（翻译接口不返回 token 用量）。

<a id="dev"></a>

## 开发与测试

```bash
find src -name '*.mjs' -print0 | xargs -0 -n1 node --check   # --check 一次只收一个文件，需覆盖 src/hy/
node --test test/*.test.mjs      # 必须用 glob，node 24 下传目录会 MODULE_NOT_FOUND

cd worker && node scripts/build.mjs && node test-hardening.mjs && node check-size.mjs
```

- 零运行时依赖：`src/` 只 import `./xxx.mjs` 与 `node:` 内置模块。
- 180 语言扫掠测试使用仓库内 `test/fixtures/rf_langs.json`，离线运行。这 180 条是陪读蛙发来的**语言标签**（`englishName` / ISO 码），去重后落在 `KNOWN_LANGS` 的 178 个代码上（如 `zh-TW` 与 `zh-Hant` 同码），所以「180/180」指标签全覆盖，不是 180 个独立语言代码。
- CI（`.github/workflows/ci.yml`）在每次 push / PR 上跑插件测试，并校验 `worker.js` 与 `src/` 同步。
- 模块接口见 [CONTRACT.md](./CONTRACT.md)。

| 模块 | 职责 |
| --- | --- |
| `src/index.mjs` | 插件入口：豆包 config / auth / provider hook 与请求分发 |
| `src/lang.mjs` | 语言归一化、指令解析、目标语言兜底 |
| `src/units.mjs` | `%%` 拆包与回填、三上下文模式、句子缝合、分批 |
| `src/doubao.mjs` | 豆包上游请求（扩展协议伪装）、三引擎、Cookie 校验、账号信息、重试与错误语义 |
| `src/hy/upstream.mjs` | Hy 匿名登录、SSE 解析、单段翻译与错误映射 |
| `src/hy/langs.mjs` | 插件语言标签 → Hy 38 个上游代码 |
| `src/hy/plugin.mjs` | Hy 供应商：config / auth / provider hook |
| `src/protocols.mjs` | OpenAI Chat / Responses / Anthropic 三协议适配与渲染 |
| `src/errors.mjs` | 统一错误类型与状态码映射 |
| `worker/src/worker-entry.mjs` | Worker 外壳：鉴权、按 model 分派、CORS、/v1/models |

---

<div align="center">

<sub>只用本人账号，别把 Cookie 交给任何人</sub>

</div>
