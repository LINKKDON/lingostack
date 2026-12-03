# 插件内部模块契约（冻结版）

本文件是团队并行开发的唯一接口依据。**任何模块都不得修改别人的导出签名**；发现契约有问题先改本文件并通知 lead。

## 0. 目标

本仓库的**仓库根目录即 magpie 插件形态**，供 magpie 插件市场 / `github:` / `file://` 安装，用于陪读蛙、Cherry Studio 等 OpenAI 兼容客户端。同一份翻译内核的 Cloudflare Worker 形态在 `worker/` 子目录（`worker/worker.js` 由本目录 `src/` 打包生成，见 `worker/scripts/build.mjs`）。
**`worker/` 子目录下的 Worker 形态由 `src/` 打包生成，不要手改 `worker/worker.js`；改逻辑只改 `src/`。**

插件 = 把 Worker 的翻译内核移植到 magpie 的 OpenCode 插件 API 里，融合两者优势：

| 优势来源 | 要保留的能力 |
| --- | --- |
| Worker | 180 语言归一化 + 目标语言永不失败（兜底默认值）、`%%` 分隔符由服务端保管、`default`/`subtitle`/`subtitle-context` 三上下文模式（`subtitle-context` 会把被切碎的句子重新缝合后整句翻译）、错误码语义（429 `upstream_rate_limit` + Retry-After、499、504）、5xx 重试 1 次 |
| magpie 插件 | 免部署（宿主内跑）、单协议（openai-chat）、三引擎（doubao-ai-translation / volcengine-translate / microsoft-translator）、宿主提供 `/v1/models`、插件选项 UI、Cookie 登录 + 过期提示 |

## 1. 运行环境与硬约束

- 宿主在 **Bun** 里加载插件，本机开发用 **Node ≥ 24**（`node --check` 与 `node:test` 可用）。
- **零运行时依赖**：不新增 npm 依赖，只用标准库（`TextEncoder`/`TextDecoder`/`crypto.randomUUID`/`AbortSignal`）。插件必须能 `file://` 直接加载。
- 所有模块是 **ESM `.mjs`**，`export` 具名符号，不写 `export default`（除 `src/index.mjs` 的插件函数）。
- 不读 `plugin-auth.json`：凭据只从 `getAuth()` 拿。
- 不打印 Cookie / key 到日志。
- 注释与文档字符串用英文；面向用户的报错文案用英文（与 Worker 一致），README 用中文。

## 2. 模块清单与导出签名

### `src/errors.mjs`（已由 lead 冻结，勿改）

```js
export class ServiceError extends Error { code; status; param; retryable; headers }
export const invalid = (message, code = "invalid_request", param = null) => ServiceError
export const configError = (message, code = "configuration_error") => ServiceError
export const upstreamError = (message, code = "upstream_http_error", status = 502, headers = null) => ServiceError
export function errorType(status): string            // 429→rate_limit_error, 401→authentication_error, 499→request_cancelled, <500→invalid_request_error, else api_error
export function errorPayload(error, fallback?): { status, headers, body: { error: { message, type, code, param } } }
export function abortError(error, { timeoutSignal, requestSignal }): ServiceError | null
```

### `src/lang.mjs`（agent: lang）

```js
export const KNOWN_LANGS: string[]                    // Worker 的 ~180 个语言码，顺序保留
export const LANGUAGE_NAMES: Record<string, string>   // 小写语言名 → tag（Worker 的 `j` 表，约 200 条）
export const LANGUAGE_PATTERN: RegExp                 // 抓「指令后面的整段短语」，见下
export function normalizeLanguage(raw: string): string | null   // 名字/代码 → tag；不认识返回 null，绝不 throw
export function requireLanguage(raw: string, param = "target_lang"): string  // 不认识抛 invalid(...,"unsupported_target_language",param)
export function stripInstruction(content: string): { instruction: string, body: string }   // 仅当指令独占首行且其后仍有非空正文时才剥离；单行文本一律当正文（否则会 400）
export function languageFromInstruction(instruction: string): string | null
export function languageFromContexts(contexts: string[]): { language: string | null, conflicting: boolean }
export function resolveTargetLanguage({ explicit, instruction, contexts, fallback }): string
export function languageName(tag: string): string     // tag → 展示名（缺省回 tag 本身）
```

`resolveTargetLanguage` 语义（**这是修掉原插件 bug 的核心**）：
1. `explicit`（body.target_lang 或 `x-doubao-target-lang`）存在 → `requireLanguage(explicit)`（不认识就 400 `unsupported_target_language`）。
2. `instruction` 里能抽出语言 → 用它。
3. `contexts` 里能抽出语言 → 用它；抽到 ≥2 个不同 tag → 抛 `invalid("Conflicting target languages.", "invalid_request")`。
4. 否则 → `fallback`（默认 `"zh"`）。**只要 fallback 合法就绝不抛错。**

`normalizeLanguage` 必须能识别陪读蛙 `@read-frog/definitions` 的全部 180 个 `englishName`（如 `Simplified Mandarin Chinese`→`zh`、`Traditional Mandarin Chinese`→`zh-Hant`、`Brazilian Portuguese`→`pt`、`Standard Arabic`→`ar`、`Cantonese`→`zh`、`Modern Greek (1453-)`→`el`、`Swahili (individual language)`→`sw`），以及 ISO 码（`zh-Hans`/`zh-TW`/`pt-BR`/`es-419`）。

### `src/units.mjs`（agent: units）

```js
export const BATCH_SEPARATOR = "%%"
export const SEPARATOR_LINE = /^[ \t]*%%[ \t]*$/      // 独立一行的分隔符
export function splitUnits(text: string, mode?: "default"|"subtitle"|"subtitle-context"): Segment[]
// Segment = { text: string, separator: string }
// text === "" 表示这是分隔符占位单元，不上传上游
export function collectTexts(segments: Segment[]): string[]        // 过滤空 text
export function rebuild(segments: Segment[], results: string[]): string
export function planBatches(texts: string[], { size = 50, chars = 10000, maxBatches = 4 }): string[][]

// 句子缝合（仅 subtitle-context 模式使用）
export function mergeCues(segments: Segment[], { maxChars = 800 }?): Node[]
// Node = { kind: "literal", text: string } | { kind: "sentence", parts: { text: string, separator: string }[] }
export function collectCues(nodes: Node[]): string[]              // 每个 sentence 用单个空格 join 成一条
export function splitMerged(translation: string, parts: { text: string }[]): string[]
export function rebuildCues(nodes: Node[], results: string[]): string
```

关键语义：`%%` 行**永远不进 `text`**，只作为 `separator` 挂在相邻段上；`rebuild` 把原文逐字拼回。这样模型即使把 `%%` 译成「百分号」也不影响对齐。

`subtitle-context` 模式的额外语义（句子缝合）：字幕 cue 是**显示**单位而非语言单位，一个句子常被切到多个 cue（"I told him that" / "we should leave before" / "the storm hits."）。逐条发上游时每段都丢掉主语或宾语。`mergeCues` 把 cue 按句末标点（`SENTENCE_END`）重新拼成整句，`collectCues` 用单个空格合并成一条字符串送上游，`rebuildCues` 再把整句译文摊回原来的 cue（译文按行数精确对齐，否则按源 cue 字符长度比例切分，切口尽量落在空白处）。`maxChars`（默认 800）防止无句末标点的长 cue 吞掉整篇。`default`/`subtitle` 的行为完全不变。

`splitMerged` 的硬约束：**每片切点严格递增**，因此只要译文长度 ≥ cue 数，就不会出现空片；译文比 cue 短时允许后几片为空（宁可空片也不丢字）。行数精确对齐只在**每一行都非空**时采用，避免 `"x\n"` 这种尾换行被当成两行。`worker.js` 内的 `splitMerged`/`snapCut` 必须与此逐字同源。

### `src/doubao.mjs`（agent: doubao）

```js
export const BASE_ORIGIN = "https://www.doubao.com"
export const DESKTOP_PARAMS: Readonly<Record<string, string>>    // 豆包官方浏览器扩展（v1.38.0）的**固定**查询参数：aid=586864、real_aid=586864、device_platform=web、version=1.38.0、version_code=20800、pc_version=1.38.0、pkg_type=release_version、is_new_user=0、language=zh、browser_language=zh-CN、region=CN、sys_region=CN、samantha_web=1、use-olympus-account=1。**不含** tea_uuid / web_tab_id
export function desktopParams(extra?): Record<string, string>    // 固定块 + **每次调用新生成**的 tea_uuid（18 位数字）与 web_tab_id（UUID v4），按扩展的键序输出，extra 追加在后
export const EXTENSION_VERSION = "1.38.0"          // 伪装对齐的扩展版本
export const buildUpstreamUrl = () => string    // 每次调用返回带新 desktopParams 的完整 URL；绝不能是裸路径
export const USER_AGENT: string                        // Chrome/147 Windows，替代 Node 默认的 `node`
export const BROWSER_HEADERS: Readonly<Record<string, string>>   // UA / Origin / Referer / accept-language / sec-ch-ua* / sec-fetch-* / agw-js-conv: str
export const ENGINES: Record<string, string>          // { "doubao-ai-translation": "1", "volcengine-translate": "0", "microsoft-translator": "3" }
export const MODEL_ALIASES: Record<string, string>    // { "doubao-ai": "doubao-ai-translation" }（改名前旧 id 仍可用）
export const DEFAULT_MODEL = "doubao-ai-translation"
export function resolveEngine(model?: string): string             // 未知 model 抛 ServiceError 404 model_not_found；model id 大小写不敏感，并接受 provider/model 形式
export function validateCookie(raw: string): string                // 接受三种粘贴形式：裸 sessionid 值（自动补 "sessionid="）、Cookie header、浏览器导入的 Cookie JSON（转 header）；拒绝 CR/LF 注入；只要求 sessionid 或 sessionid_ss；畸形的 header（空值、`=` 两侧带空格、缺 `=` 的段）会被重建为规范形式而非原样透传；失败抛 configError
export const buildAccountInfoUrl = () => string                   // 豆包 /passport/account/info/v2/ 端点（同样每次新参数块 + account_sdk_source/sdk_version）
export async function fetchAccountInfo({ cookie, fetchImpl, signal }): Promise<{ uid: string, name: string }>
// 校验 Cookie 并自动取账号名：会话有效返回 { uid, name(screen_name 优先) }；会话过期/访问者/非 2xx 抛 ServiceError 401 upstream_auth_error
export function buildUpstreamBody({ texts, target, engine, scene }): object
export async function translateBatch({ texts, target, engine, scene, cookie, fetchImpl, signal, requestSignal, retries }): Promise<string[]>
export function parseUpstreamStream(text: string, expected: number): string[]   // 解析 SSE，按 index 对齐，缺失/越界抛 upstream_stream_error
```

`translateBatch` 必须实现：上游 5xx 重试 1 次（200–399ms 随机退避）；429 → `upstream_rate_limit` 并透传合法 `retry-after`；空 body → `upstream_incomplete_result`；`{"code":710012001}` → `upstream_auth_error`；`{"code":710022002}` / `{"code":710022013}` → `upstream_quota_exceeded`(429)；超时 → `upstream_timeout`(504)；客户端断开 → 499。

**伪装要求（合规观察点）**：本插件伪装的是豆包**官方浏览器扩展**的翻译接口（不是桌面端）。所有上游请求（翻译与账号查询）必须带 `desktopParams()` 生成的查询串和 `BROWSER_HEADERS`（`Referer: https://www.doubao.com/`、`Accept: text/event-stream`、`agw-js-conv: str`）；Node 默认 `User-Agent: node` 是最明显的特征，绝不能裸发。上游调用按 `maxConcurrency`（默认 `4`，取值 1–4）并发，保证翻译吞吐；上限来自 `planBatches` 的 4 批上限，更大的值没有意义。`tea_uuid` / `web_tab_id` **必须每个请求重新生成**：模块级常量在 Worker 里等于整个 isolate 共用一个 id，反而成为跨用户关联特征。

### `src/protocols.mjs`（agent: protocols）

```js
export const CHAT_PATH = "/v1/chat/completions"
export const PROTOCOLS = { "/v1/chat/completions": "openai-chat" }
export function protocolOf(pathname: string): string | null       // 不认识的路径返回 null（调用方 400）
export function adaptRequest(protocol: string, body: object, { headers, options }): Request
// Request = { protocol, model, stream, includeUsage, target, text, contexts, contextMode, scene }
//   contexts: string[] —— system/developer/instructions 的纯文本，供 lang.resolveTargetLanguage 抽语言用
export function renderResponse(protocol: string, { id, model, content, usage, created } = {}): object
export function renderStream(protocol: string, { id, model, content, includeUsage, usage, created } = {}): string   // 完整 SSE 文本
export function checkCapabilities(body: object): void   // 不支持的能力抛 unsupported_feature
```

只实现 OpenAI Chat Completions：能拿到最后一条 user 文本、system/developer 上下文、`target_lang`、`stream`、`stream_options.include_usage`。`/v1/responses`、`/v1/messages` 一律 400，不再适配。

### `src/limits.mjs`（数值事实源）

```js
export const LIMITS = { pluginBodyBytes, workerBodyBytes, totalChars, unitChars, units, mergedChars, batchSize, batchChars, batches, hyUnitChars, hyTotalChars, hyMaxConcurrency, defaultConcurrency, maxConcurrency, workerResponseBytes, workerOverallTimeoutMs, workerRequestTimeoutMs }
export const DOUBAO_MODELS = [{ id, name, engine } × 3]
```

插件、Worker、README、本文档的每一个数值都从这里取；`test/docs.test.mjs` 比对表格与常量，改动只改这一处。

### `src/plugin-kit.mjs`（两供应商共用骨架）

```js
export function pickInt(value, fallback, { min, max }): number
export function pickString(value, fallback): string
export function timeoutSignal(ms): AbortSignal | undefined
export function combineSignals(...signals): AbortSignal | undefined
export function makeFailure({ expiredCodes, fallbackMessage }): (error) => Response
export function createClientCache(limit): { get(key, create), set(key, value), size }
export async function readAdaptedRequest(request, { baseURL, maxBodyBytes, options }): { protocol, adapted }
```

### `src/index.mjs`（lead）

导出 `DoubaoTranslatePlugin`（async 函数，同时是 `default`）与 `HyTranslatePlugin`（`src/hy/plugin.mjs` 的再导出），两个函数**引用不同**：magpie 的 `servers()` 收集入口模块的全部函数导出并按引用去重，因此一个包提供两个供应商；注册后 config、auth、loader、并发各自独立。**失败域例外**：宿主逐函数 `await fn(input, options)` 且不捕获，任一 provider 在构造期抛错会让整包 `loaded: 0`，所以两个入口都不得在构造期抛错：非法数值与空白选项回落默认值，非法目标语言保留到请求期返回 400。数值选项是**包级共享**的（`input.magpie.options(provider)` 只返回 `auth.options` 声明的布尔开关），Hy 的数值键因此带 `hy` 前缀（`hyMaxConcurrency`/`hyRequestTimeoutMs`/`hyTotalTimeoutMs`），不得复用豆包同名键。

`HyTranslatePlugin` 组装同一套 `auth` / `config` / `provider` hooks，但只复用 `protocols` / `units` / `lang` / `errors`，上游换成 `src/hy/upstream.mjs`。

`provider.models(provider, { auth })` 只返回静态模型表，**不得因凭证缺失或过期而失败**：仅当 `auth.type === "api"` 且 `auth.key` 非空时才探活，且探活异常一律吞掉（模型列表照常返回，登录态留到第一次真实请求再报 401）。

### `src/hy/langs.mjs`（hy）

```js
export const HY_LANGS: readonly string[]      // 38 个上游语言码，繁体是 zh-TR
export function toHyLang(tag: string): string | null
export function hyLanguageList(): string       // 错误消息里的可用语言清单
```

映射只在 `toHyLang` 里发生：插件语言层给的是豆包标签，`zh-Hant/zh-HK/zh-TW → zh-TR`、`en-US → en`、`pt-BR → pt`、`in → id`、`tl → fil`、`es-ES → es`，其余按 base code 回落；映射不到返回 `null`，调用方转 400。

### `src/hy/upstream.mjs`（hy）

```js
export const HY_BASE = "https://translate.hunyuan.tencent.com"
export const HY_SCENE = "web_auto"
export const HY_MAX_CHARS = 10000
export function createHyAuth({ deviceId, fetchImpl }): { deviceId, authorize, reauthorize }
export function createSseState(): object
export function feedSse(state: object, chunk: string): object
export async function translateSegment({ text, targetLang, auth, signal, fetchImpl }): { text, detected }
```

- 登录：`POST /api/login/anon`，body `{deviceId}`，头 `x-source: pc_plugin`；返回 `{userId, token, maxAge}`，**`maxAge` 单位是秒**，提前 60 秒失效；`authorize` 单飞，`reauthorize` 强制重登。
- 翻译：`POST /api/v1/translate`，body `{source_text, source_language:"auto", target_language, scene:"web_auto"}`；401/403 重登后**只重试一次**；`application/json` 走 `translated_text` 回退，否则按 SSE 拼 `choices[0].delta.content`。
- 错误：`sign_in_expired`(401) / `sign_in_failed`(502) / `upstream_rate_limited`(429) / `upstream_rejected`(400) / `content_filtered`(400) / `empty_translation`(502) / `upstream_bad_response`(502) / `upstream_error`(502)。

### `src/hy/plugin.mjs`（hy）

```js
export const HY_PROVIDER = "txhy-translate"
export const HY_BASE_URL = "https://txhy-translate.invalid/v1"
export const HyTranslatePlugin: (input, rawOptions) => Promise<PluginHooks>
```

- `auth.single = true`：key 就是 `deviceId`，重新登录替换同一身份，不累积匿名账号。
- 保真流程与豆包一致：`splitUnits → collectTexts → planBatches({ chars: 10000, maxBatches: 4 }) → rebuild`；单段 > 10000 字符直接 413。
- Hy 上游没有批量接口：**单元级**并发 `maxConcurrency`（默认 4，取值 1–16），每个单元一次请求；`planBatches` 只用于 4 批 × 10,000 字符的体积校验。豆包仍是每批内串行、批间并发 4。
- 模型 id 只有 `hy-translation`；缺省或空白取它，`provider/model` 形式取最后一段，其余**字符串** id 返回 404 `model_not_found` 并列出可用模型（与 `resolveEngine` 同语义）；非字符串由公共协议层返回 400 `invalid_request`。

### Worker 外壳的已知差异（有意保留，不算契约违反）

`src/index.mjs` 是**宿主专用**入口（`node:crypto` 只在这里用），Worker 包只从 `src/doubao.mjs`、`src/hy/plugin.mjs` 等模块取核心；`worker/scripts/build.mjs` 的 `node:` 闸门保证它不会被打进 `worker.js`。

`worker/src/worker-entry.mjs` 是 Worker 特有的 HTTP 外壳。**同一路径分派两个上游**：`/v1/chat/completions` 按 `model` 选择，`hy-translation` 走 Hy（免 Cookie、仍需 `API_KEY`、上限 40,000 字符、并发 4、isolate 内缓存 token），其余走豆包；`/v1/models` 返回 3 个豆包模型加 `hy-translation`。以下行为只存在于 Worker：请求体上限 **256 KiB**（由 20,000 字符上限推出，`\uXXXX` 转义下最坏约 120 KB）、`assertPlainText` 拒绝 HTML/YAML 包裹（400 `unsupported_input`）、不支持的字段只拒 `tools`/`functions`/`reasoning`、重试固定 1 次、并发 `DOUBAO_MAX_CONCURRENCY` 1–4。插件侧对应行为：2 MiB 上限、不额外校验包裹、`checkCapabilities` 拒更长字段清单、`maxRetries` 可配。改任一侧都要同步 `worker/README.md` 的差异表。

## 3. 错误码表（两形态共用，勿增删）

| status | code |
| --- | --- |
| 400 | `invalid_request` / `unsupported_input` / `empty_translation_input` / `unsupported_feature` / `unsupported_target_language` |
| 401 | `unauthorized`（magpie 宿主鉴权，插件不校验） |
| 404 | `model_not_found`（插件形态；Worker 形态另有 `not_found`） |
| 413 | `request_too_large` |
| 429 | `upstream_rate_limit` / `upstream_quota_exceeded` |
| 499 | `request_cancelled` |
| 502 | `upstream_auth_error` / `upstream_http_error` / `upstream_network_error` / `upstream_incomplete_result` / `upstream_stream_error` |
| 503 | `configuration_error` |
| 504 | `upstream_timeout` |

hy 供应商新增（仅插件形态，Worker 不涉及）：

| status | code |
| --- | --- |
| 400 | `target_lang`（未指定或不在 38 码内，消息列出全部码）/ `upstream_rejected` / `content_filtered` |
| 401 | `sign_in_expired`（带 `X-Magpie-Sign-In: expired`） |
| 502 | `sign_in_failed` / `empty_translation` / `upstream_error` / `upstream_bad_response` / `upstream_network_error` |
| 429 | `upstream_rate_limited` |

`usage(getAuth)` 在未登录时返回 `{plan: "匿名（未登录）", windows: []}`，不抛错。

## 4. 验收（每人自查 + lead 集成）

1. `node --check <每个文件>` 通过。
2. `node --test test/*.test.mjs` 全绿（必须 glob）。
3. 语言覆盖：陪读蛙 180 个语言名 **180/180** 能解析出 tag（不是抛错）。
4. `%%` 四种变异（原样 / 全角 / 空串 / 译成「百分号」）**全部**能正确回填。
5. 零依赖：`grep -rn "from \"[^.]" src` 只允许 `node:` 前缀。
