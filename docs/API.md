# 译栈·LingoStack API 与配置参考

[English](API.en.md) · [项目首页](../README.md) · [部署与运维](OPERATIONS.md) · [开发与测试](DEVELOPMENT.md) · [行为契约](../CONTRACT.md)

本文描述仓库当前实现，不把 OpenAI SDK 的完整能力当成译栈承诺。译栈只把**最后一条 `user` 的纯文本**交给翻译服务，`system` / `developer` 只用于提取目标语言；它不是聊天、工具调用或任意提示词执行后端。客户端接入步骤见[项目首页](../README.md)，下面区分 magpie 插件与独立 Worker 的真实边界。

## 1. 两种形态

| 项目 | magpie 插件 | Cloudflare Worker |
| --- | --- | --- |
| 包 / 标识 | 根包 `lingostack`；provider 为 `doubao-translation`、`txhy-translate` | 包 `lingostack-worker`；`wrangler.name` 为 `lingostack` |
| API 入口 | 宿主 loader 拦截本地占位 origin；不是独立公网 HTTP 服务 | 自己部署的 HTTPS origin，例如 `https://lingostack.example.com/v1` |
| Doubao baseURL | `https://doubao-translation.invalid/v1`，保留原值 | 客户端使用自己的 Worker `/v1`，不是该占位 origin |
| Hy baseURL | `https://txhy-translate.invalid/v1`，保留原值 | 同一个 Worker `/v1`，按 `model` 分支 |
| 凭据 | 宿主管理的 Doubao Cookie / Hy 匿名 deviceId | 客户端传 `API_KEY`；Doubao Cookie 保存在 Worker secret；Hy 自动匿名登录 |
| 模型发现 | provider 配置与 loader 的静态模型表；不依赖 Cookie 在线验证成功 | `/v1/models` 返回三个 Doubao 模型与一个 Hy 模型 |
| 参数适配 | 共用严格的 [protocols](../src/protocols.mjs) | 独立 [Worker HTTP 外壳](../worker/src/worker-entry.mjs)，部分检查更宽松 |

上述 `.invalid` 地址由插件宿主截获。不要把它们当真实翻译站点访问，也不要把 Doubao Cookie 放进客户端的 `Authorization`。

## 2. 路由、method 与鉴权

### 插件 loader

- 仅处理对应 provider origin 上的 `POST /v1/chat/completions`。路径区分大小写，允许尾部 `/`；query 不影响识别。
- origin、method 或路径不匹配时，loader 返回 `400 / invalid_request`；不是 Worker 的 `404 / 405`。
- 请求体必须是 JSON object。没有 `/v1/responses`、`/v1/messages`、`/health` 或插件内的 `GET /v1/models` HTTP 实现。宿主自己的网关鉴权、路由或模型列表不属于此 loader 的 API。
- Doubao 从宿主 `getAuth()` 的 `type: "api"` / `key` 取 Cookie；Hy 从同一结构取保存的 deviceId。loader 不把入站 Bearer 当作这两个凭据。

### Worker

| 路由 | method | 鉴权 | 实际行为 |
| --- | --- | --- | --- |
| `/health` | `GET` | 无 | `{"status":"ok","runtime":"cloudflare-workers"}`；只代表外壳可响应，不检查 API Key、Cookie 或上游 |
| 任意路径 | `OPTIONS` | 无 | `204`，CORS 预检；不会做路由验证 |
| `/v1/models` | 推荐 `GET` | API Key | 当前代码没有 method 限制，除提前处理的 `OPTIONS` 外其他 method 也返回模型表 |
| `/v1/chat/completions` | `POST` | API Key | 翻译；其他 method 为 `405 / method_not_allowed` |
| 其他路径 | 任意非 `OPTIONS` | 路由先检查 | `404 / not_found`，包括 `/v1/chat/completions/` 尾部 `/` |

`API_KEY` 必须至少 16 字符且无空白；配置不满足时是 `503 / configuration_error`。客户端使用 `Authorization: Bearer <API_KEY>`，也接受 `x-api-key: <API_KEY>`。优先取匹配 Bearer 格式的值，再取 `x-api-key`；**错误的 Bearer 会遮住正确的 `x-api-key`**。Key 不匹配为 `401 / unauthorized`。query 不参与鉴权或参数解析。

Worker 所有响应附带 `x-request-id` 与 CORS：允许 origin `*`、methods `POST, GET, OPTIONS`，允许 headers `authorization, content-type, x-api-key, x-doubao-target-lang, x-doubao-scene, x-doubao-context-mode`，向浏览器暴露 `retry-after, x-request-id`。这里没有额外的应用层每 Key 请求速率/日配额控制；单次翻译并发上限不等于所有入站请求的全局并发上限。

## 3. 请求体与兼容边界

两形态都要求 JSON object，建议 `Content-Type: application/json`；当前代码不以该 header 作为 JSON 解析的前置门槛。

| 字段 | 插件 | Worker |
| --- | --- | --- |
| `messages` | 非空数组；每条 role 只能是 `system / developer / user / assistant`；所有条目都会验证，即使不是最终待翻译消息 | 数组，每条必须是 object；选最后一个 `role: "user"`；其他 role 的无关内容通常忽略 |
| `content` | string，或仅含 `{ "type": "text", "text": "…" }` 的数组；数组直接连接，不自动加换行；仅 assistant 可为 null | 最后 user 必须是 string；system/developer 仅收集 string；text-parts 数组不转换 |
| 待翻译消息 | 最后 user 必须非空白；此前 user 与 assistant 不作为上下文发给上游 | 同样只翻最后 user；空白输入最终为 `empty_translation_input` |
| `model` | 缺失/null/精确空串视作默认；非 string 的非空值 `400 / invalid_request` | 非 string 或 trim 后空白视作默认 Doubao 模型；Hy 由可识别的 string id 选中 |
| `target_lang` | string，优先级见下一节；非空非 string 为 `400 / invalid_request` | 非空值进入语言解析；未知 Doubao 值 `400 / unsupported_target_language`，Hy 为 `400 / target_lang` |
| `stream` | 只有精确 `true` 开启 SSE；其他值按 false 处理 | 如出现必须为 boolean，含 null 也报 `400 / invalid_request` |
| `stream_options.include_usage` | 只有精确 `true` 加 usage SSE 帧；其他值忽略 | 相同 |
| `doubao_scene` | 优先于场景 header；Hy 也做格式检查，但不使用其值 | 忽略；Doubao 场景只读 header / env，Hy 不读场景 |
| `temperature / top_p / max_tokens / stop / seed` 等采样字段 | 未实现、忽略 | 未实现、忽略 |
| `source_lang / instructions / context_mode / api_key` 等其他 body 字段 | 未实现、忽略；不会代替 header 或鉴权 | 相同；未知字段被忽略不代表对应能力受支持 |

插件对下列字段采用显式能力检查：

- 顶层 `tools, functions, function_call, conversation, reasoning, reasoning_effort, background, audio, prediction, prompt`；消息内 `tool_calls, function_call, audio, tool_call_id, image_url`：有值时报 `400 / unsupported_feature`，`param` 为字段名。
- 这里“有值”排除 `null / undefined / false / "" / [] / {}`；例如 `tools: []` 在插件中可通过，而 `tools: [{}]` 报错。
- `tool_choice` 有值时仅允许 `"none"`；`thinking` 有值时仅允许 `type: "disabled"`；`n` 非 null 时必须是数字 `1`；`modalities` 有值时只能是仅含 `"text"` 的数组；`response_format` 有值时仅允许 `type: "text"`。
- image/audio content part、`tool` role 以及其他非纯文本内容报 `unsupported_input`；结构错误可能报 `invalid_request`。

Worker 只在顶层 `tools / functions / reasoning` **出现**时返回 `400 / unsupported_feature`（即使值是 `null / false / []`）。其他能力字段不做插件同等检查，例如 `n`、`response_format`、消息内 `tool_calls` 可能被忽略。Worker 另有 HTML/YAML 包装启发式检查：选中正文以 `<yaml` / `<text` 起始，或命中特定 HTML 标记形式时，报 `400 / unsupported_input`；这不是通用 HTML 解析器，插件没有这道检查。给翻译模板传纯文本，不应依赖宽松检查执行聊天或工具行为。

## 4. 模型 ID、别名与响应 model

| provider / Worker 分支 | canonical model | 兼容输入 | 缺省与响应 |
| --- | --- | --- | --- |
| Doubao | `doubao-translation` | 兼容别名 `doubao-ai`、`doubao-ai-translation` | 缺省选此引擎 |
| Doubao | `volcengine-translate` | canonical id | 同上游火山翻译服务分支 |
| Doubao | `microsoft-translator` | canonical id | 同上游微软翻译服务分支 |
| Hy | `hy-translation` | 旧别名 `hy` | Hy 插件缺省选此模型；Worker 需要指定 Hy id 才进入 Hy 分支 |

Doubao ID 匹配不区分大小写，接受 `provider/model` 的最后一个 `/` 分段（例如 `doubao-translation/doubao-ai`）。Hy 按 `/ : @ #` 或空白分段，任一分段为 `hy-translation` 或 `hy` 即匹配；如 `txhy-translate:hy@slot`。未知模型是 `404 / model_not_found`。

**响应的 `model` 不完全相同：**插件 Doubao 原样保留已适配的客户端 model（缺省时为 `null`，即使内部用了默认引擎）；Worker Doubao 返回 canonical id。Hy 两形态都返回客户端 trim 后的原 id，缺省则 `hy-translation`，不会把 `hy` 悄悄替换成 canonical id。模型列表只列 canonical id。模型展示的 token/context 数字是保守宿主预算，不是上游实际 token 配额；实际输入限制见第 7 节。

## 5. 目标语言、header 优先级与指令剥离

### 解析顺序

两种上游的正常非空输入都按以下顺序短路：

1. 显式目标：先 body `target_lang`，再 `x-doubao-target-lang`（Hy 复用该历史 header 名）。
2. 最后 user 开头的、可识别的翻译指令中指定的目标。
3. 所有 string `system / developer` 中可识别的目标语言提示。
4. 配置默认：插件 Doubao `targetLang`；插件 Hy `hyTargetLang ?? targetLang` 再回退 `zh`；Worker 分别是 `DOUBAO_DEFAULT_TARGET_LANG` / `HY_DEFAULT_TARGET_LANG`，缺省 `zh`。

**空值边界有差异，不要发送空目标来表达 header 优先：**

| body `target_lang` | 插件 | Worker |
| --- | --- | --- |
| 缺失或 null | 读取 header | 读取 header |
| `""` | 读取 header | 遮住 header；继续到指令 / 上下文 / 配置 |
| `"   "` | 遮住 header；继续到指令 / 上下文 / 配置 | 相同 |

未知的**显式非空目标**报错，不悄悄回退。未知的指令/上下文语言提示会跳过；若多个可识别 system/developer 目标互相冲突，报 `400 / invalid_request`。显式目标或 user 指令已成功命中时，后续上下文不再参与，也就不触发后续冲突检查。仅写 `"Japanese"` 的 system 内容不等于目标提示，使用 `Translate into Japanese` 等可识别语式。

语言名、常用区域码和别名以 [Doubao 语言解析表](../src/lang.mjs) 与 [Hy 原生映射](../src/hy/langs.mjs) 为准，完整客户端标签见[项目首页](../README.md)。保留服务差异：Hy 的 `yue` 是粤语，繁体 canonical code 为 `zh-TR`（可由 `zh-TW / zh-Hant` 等映射）；Doubao 共享语言归一化会把 Cantonese / `yue` 合并到 `zh`。源语言由上游自动判断，body `source_lang` 不生效。

### 指令只用来选择目标，不作为上游提示词

识别正文**绝对开头**的 `Translate into Chinese:`、`Please translate to French:`、`翻译成日语：` 等前缀，也识别独占首行、后面有正文的无冒号翻译指令。匹配后从待翻译正文剥离指令与随后的开头换行。比如：

```json
{
  "model": "doubao-translation",
  "messages": [{"role": "user", "content": "Translate into Chinese:\nHello, world!"}]
}
```

实际翻译的是 `Hello, world!`。即使 body 显式指定了另一种语言，匹配到的前缀仍会剥离，只是显式目标优先。未知语言的前缀也可能被剥离，再从上下文/配置找目标。只有指令、没有后续正文的文本，或任意缩进/未匹配语式，不保证被剥离；它们按普通源文本处理。不要把此逻辑当作任意自然语言提示词解析。

## 6. 分隔符与 context mode

仅 header `x-doubao-context-mode` 参与选择；body `context_mode` 不生效。插件与 Worker Doubao 的取值都 trim、转小写，允许 `default / subtitle / subtitle-context`。

| 模式 | Doubao | Hy |
| --- | --- | --- |
| `default` | 每个非空行为翻译单元；空行、换行与独占一行的 `%%` 由本地重建 | 始终采用这一拆分方式；每单元单独请求，并恢复该单元前后空白 |
| `subtitle` | 仅在独占行 `%%` 处分 cue，保留 cue 内换行 | 不做字幕模式 |
| `subtitle-context` | 先按 cue 切分，再按标点/长度阈值拼句翻译，最后近似按比例分回 cue | 不做跨 cue 拼句或回填 |

`%%` 必须独占一行（允许两侧空格/tab）；句中的 `a %% b` 不是分隔符。分隔行留在本地，不作为翻译负载发上游。`default` 模式还在本地保留空白行和行间换行；Doubao 的 `subtitle` / `subtitle-context` 则会把 cue 内换行、空行随正文发送上游，其保真依赖上游响应，不保证逐行原样保留。两种字幕模式中的 cue 边界由本地重建。这不是 SRT/VTT 解析器，不会解析或特殊保护时间戳。

兼容边界：插件 Hy 虽不使用 mode，仍经过公共适配器，因此**无效 mode 会报错**；Worker Hy 完全忽略此 header，甚至无效值也不验证。真实 HTTP/loader 使用标准 `Headers`，其会去除 header 首尾的 HTTP 空白；只含空格/tab 的模式头因此变为空串，插件与 Worker Doubao 均按 `default` 处理。`subtitle-context` 的约 800 字符是“添加 cue 后”的拼句阈值，不是单 cue 的硬上限，也不是语义/时间轴精确对齐保证。

场景参数只影响 Doubao：插件 `body.doubao_scene → x-doubao-scene → rawOptions.scene → 2`，Worker `x-doubao-scene → DOUBAO_DEFAULT_SCENE → 2`。插件 body/header 接受数字 1–6 或单个数字字符串；Worker header 用 `Number()` 后检查整数 1–6。无效请求场景报 `400 / invalid_request`；无效 Worker env 场景报 `503 / configuration_error`。插件 Hy 仍检查场景格式，但实际 Hy 上游始终使用自己的 `web_auto` 场景；Worker Hy 不读取场景。

## 7. 限额与计量单位

可配置默认值与硬限制的源头分别是 [插件入口](../src/index.mjs)、[Hy 插件](../src/hy/plugin.mjs)、[Worker 入口](../worker/src/worker-entry.mjs) 和共享 [LIMITS](../src/limits.mjs)。以下是当前实现的限制，不是上游服务承诺。

| 限制 | Doubao | Hy |
| --- | --- | --- |
| 插件原始 JSON body | 2 MiB | 2 MiB |
| Worker 原始 JSON body | 256 KiB | 256 KiB |
| 剥离指令后的正文总长 | 20,000 | 40,000 |
| 单个翻译单元 | 10,000 | 10,000 |
| 拆分/拼句后的计划单元 | 最多 200 | 最多 200（由相同规划器间接约束） |
| 本地批次规划 | 每批最多 50 单元、合计 10,000 字符；最多 4 批 | 同样检查容量，但 Hy 无批量上游接口，仍逐单元发送 |
| 上游原始响应读取上限 | 每次 512 KiB | 每次 512 KiB |
| 最终译文上限 | Worker 256 KiB；Doubao 插件未另设合并后字节上限 | 插件与 Worker 均 256 KiB |

“字符”用 JavaScript string `.length`，即 UTF-16 code units；emoji 等不一定算 1。正文总长含本地保留的分隔符/空白；batch 字符数只计实际单元。KiB/MiB 按 1024 进制计算原始 UTF-8 字节，JSON 转义也占 body 字节。

批次按原顺序贪心装箱：即使总字数未超上限，也可能因单元分布形成超过 4 批而报 `413 / request_too_large`。合并模式仍受翻译单元上限约束。超大上游响应或译文输出报 `502 / upstream_stream_error`，不是输入 `413`。减少单次正文、单行长度或单元数量，而不是调高 `max_tokens`。

## 8. 配置参考

### 插件 package-level rawOptions

数值选项由插件构造函数的第二参数 `rawOptions` 读取；宿主将同一包级对象传给两个 provider。`input.magpie.options(provider)` 只面向 provider 声明的布尔开关，不是数值选项入口；当前两个 provider 没有声明 `auth.options` 布尔开关。下列选项也不是 Worker env。

| rawOptions key | 默认 | 合法值 / 作用域 |
| --- | --- | --- |
| `targetLang` | `zh` | Doubao 默认目标；Hy 无 `hyTargetLang` 时也读取它 |
| `scene` | `2` | 整数 1–6，仅 Doubao |
| `maxConcurrency` | `4` | 整数 1–4，Doubao 单次请求批次并发；也传给宿主 auth 并发声明 |
| `requestTimeoutMs` | `45000` | 整数 1000–600000，Doubao 每批超时 |
| `totalTimeoutMs` | `180000` | 整数 1000–3600000，Doubao 翻译总超时 |
| `authTimeoutMs` | `10000` | 整数 1000–120000，Doubao 登录账户信息检查 |
| `maxRetries` | `1` | 整数 0–10，Doubao 网络/5xx 共享重试预算 |
| `hyTargetLang` | `hyTargetLang ?? targetLang` 再回退 `zh` | Hy 独立默认目标；显式空串会遮住共享值，然后回退 `zh` |
| `hyMaxConcurrency` | `6` | 整数 1–16，Hy 单元请求并发；不继承 `maxConcurrency`，且受进程级在途上限 6 约束（插件里设更大的值会被限流器压在 6；Worker 的 `HY_MAX_CONCURRENCY` 大于 6 则返回 503） |
| `hyRequestTimeoutMs` | `60000` | 整数 1000–600000，Hy 每单元超时；不继承 `requestTimeoutMs` |
| `hyTotalTimeoutMs` | `300000` | 整数 1000–3600000，Hy 翻译总超时；不继承 `totalTimeoutMs` |

整数或数字字符串均可；非法、非整数、超范围数值**回退默认，不做钳制**。语言选项先 trim；空值回退，非空但未知语言留到请求时报告 `400`。这些是源码选项示意，不是独立配置文件格式：

```json
{
  "targetLang": "zh",
  "scene": 2,
  "maxConcurrency": 4,
  "requestTimeoutMs": 45000,
  "totalTimeoutMs": 180000,
  "authTimeoutMs": 10000,
  "maxRetries": 1,
  "hyTargetLang": "yue",
  "hyMaxConcurrency": 6,
  "hyRequestTimeoutMs": 60000,
  "hyTotalTimeoutMs": 300000
}
```

### Worker env / secrets

| 名称 | 缺省 / 校验 | 作用 |
| --- | --- | --- |
| `API_KEY` | 必填，至少 16 字符、无空白 | 两个翻译分支与模型列表的客户端鉴权；用 secret |
| `DOUBAO_SESSION_ID` | Doubao 请求必需的 Cookie 凭据 | 优先于旧 `DOUBAO_COOKIE`；可用 sessionid 值、Cookie header 或浏览器 Cookie JSON；用 secret |
| `DOUBAO_COOKIE` | 兼容旧名 | 仅 `DOUBAO_SESSION_ID` 为 null/缺失时读取；主项空串会遮住它 |
| `DOUBAO_DEFAULT_TARGET_LANG` | `zh` | 仅 Doubao 默认目标 |
| `DOUBAO_DEFAULT_SCENE` | `2`，有效整数 1–6 | 仅 Doubao；请求未显式指定时校验，无效 `503` |
| `DOUBAO_MAX_CONCURRENCY` | `4`，有效整数 1–4 | 仅 Doubao；无效 `503`，不是 clamp |
| `HY_MAX_CONCURRENCY` | `6`，有效整数 1–6 | 仅 Hy 翻译单元并发；无效 `503`，不是 clamp |
| `HY_DEFAULT_TARGET_LANG` | `zh` | 仅 Hy 默认目标，不继承 Doubao 配置 |

Hy 分支不需要 Doubao Cookie，独立生成 isolate 内匿名 deviceId 并复用 token。Hy 并发由 `HY_MAX_CONCURRENCY` 设置（整数 1–6，默认 6）；Worker 没有可配置超时或 `MAX_RETRIES` env，给这些名字赋值不会改变当前实现。部署配置见 [Worker 配置](../worker/wrangler.jsonc) 与[运维指南](OPERATIONS.md)。Cloudflare 的 vars/secrets 属于具体环境，命名环境不继承这些绑定，参见 [Cloudflare environments](https://developers.cloudflare.com/workers/wrangler/environments/)；凭据用 secrets，不写到公开 vars。

### 实际超时与重试

| 路径 | 翻译总超时默认 | 单个上游请求超时默认 | 登录检查 |
| --- | --- | --- | --- |
| Doubao 插件 | **180 s** | **45 s**（每批，包含其重试） | 账户信息检查默认 10 s，可配 |
| Hy 插件 | **300 s** | **60 s**（每单元） | 匿名登录固定 10 s |
| Worker Doubao / Hy | **90 s**，固定 | **45 s**，固定 | Hy 匿名登录固定 10 s |

这是代码中翻译任务的计时器，不是从收取 HTTP body 起的整个请求墙钟预算，也不是 Cloudflare 平台限额的说明。调用方取消优先映射 `499`，任务/上游超时为 `504`；首个失败会取消同请求的兄弟任务，保留首个错误。Hy 匿名登录有共享 single-flight，某一等待者取消不会取消其他等待者的登录。

Doubao 默认对网络失败/HTTP 5xx 共享重试一次（插件可配）；取消、超时不走该重试。Doubao 的普通 HTTP 429 由进程级节流（`src/doubao-throttle.mjs`，通用实现 `src/throttle.mjs`）退避重试最多 2 次，仍失败则返回 429 并带 `Retry-After`（上游要求等待更久时原样转达，否则为合成值）；SSE 风控配额码（710022002 / 710022013）不重试。Hy 网络/5xx 共享一次重试，另有 401/403 后刷新匿名登录一次，仍失败则 `sign_in_expired`；Hy 的 429 由进程级节流（`src/hy/throttle.mjs`）退避重试最多 3 次，仍失败则返回 429 并带合成的 `Retry-After`；不自动重试任意 SSE/业务错误。

## 9. JSON 与 SSE 响应

非流式响应示意：

```json
{
  "id": "chatcmpl_example",
  "object": "chat.completion",
  "created": 1700000000,
  "model": "doubao-translation",
  "choices": [{"index": 0, "message": {"role": "assistant", "content": "你好，世界！"}, "finish_reason": "stop"}],
  "usage": {"prompt_tokens": 0, "completion_tokens": 0, "total_tokens": 0}
}
```

`stream: true` **先等待全部翻译、重建和限额检查完成，再返回已缓冲的 SSE**；不是 token 真流，也不透传上游 SSE。顺序固定：

1. 一个 `chat.completion.chunk`，`delta` 包含 `role: "assistant"` 与完整 `content`，`finish_reason: null`。
2. 一个空 `delta`，`finish_reason: "stop"`。
3. 仅在 `stream_options.include_usage === true` 时加 `choices: []` 的 usage 帧。
4. `data: [DONE]`。

`usage` 三项永远是 `0`，表示未计量，不表示真实使用量为零。服务不给 token 实时统计或剩余次数。翻译完成前发生的错误仍返回普通 JSON 错误/status，不是 SSE 内的错误事件。Worker JSON/SSE 为 `Cache-Control: no-store`，插件 SSE 为 `no-cache`。

## 10. 错误 shape、status 与登录提示

公共 envelope 来自 [errors](../src/errors.mjs)：

```json
{
  "error": {
    "message": "Translation input is empty.",
    "type": "invalid_request_error",
    "code": "empty_translation_input",
    "param": null
  }
}
```

通常 `401 → authentication_error`、`429 → rate_limit_error`、`499 → request_cancelled`、其他 `<500 → invalid_request_error`、`>=500 → api_error`。`param` 在有明确字段名时填写，否则 null；Worker 多数外壳错误未填字段名。未知内部异常为 `500 / internal_error`，不输出 stack。

| status / code | 含义与差异 |
| --- | --- |
| `400 / invalid_request` | JSON/字段格式、无效 mode/scene、目标上下文冲突等；插件的错误 route/method 也是此码 |
| `400 / unsupported_feature`、`unsupported_input` | 能力字段或非纯文本；两形态校验集合见第 3 节 |
| `400 / empty_translation_input` | 指令剥离后没有可翻译正文/单元；插件原始空白 user 可能更早报 `unsupported_input` |
| `400 / unsupported_target_language` | Doubao 未知目标；Hy 使用 `400 / target_lang` |
| `401 / unauthorized` | Worker 入站 API Key 缺失/错误 |
| `401 / cookie_missing`、`cookie_invalid` | 插件 Doubao 未登录/本地 Cookie 格式错误 |
| `401 / sign_in_missing`、`device_id_missing`、`sign_in_expired` | Hy 身份缺失/匿名登录失效；`sign_in_failed` 通常是 `502` |
| `404 / model_not_found` | 不支持的模型；插件 `param: "model"`，Worker 通常 null |
| `404 / not_found`、`405 / method_not_allowed` | Worker 路由或翻译 method 错误 |
| `413 / request_too_large` | body、正文、单元、批次规划超限 |
| `429 / upstream_rate_limit` | Doubao HTTP 429；退避重试最多 2 次后返回，上游要求等待更久时转发其 `Retry-After`，否则为合成值 |
| `429 / upstream_quota_exceeded` | Doubao SSE 配额码；不合成 `Retry-After` |
| `429 / upstream_rate_limited` | Hy HTTP 429，注意结尾 `d`；重试耗尽后返回合成的 `Retry-After`（秒） |
| `499 / request_cancelled`、`504 / upstream_timeout` | 调用方取消 / 上游或任务计时器超时 |
| `502 / upstream_auth_error` | Doubao 明确失效业务码；**插件将 HTTP status 改成 401**，Worker 保持 502 |
| `502 / upstream_http_error`、`upstream_network_error` | 其他上游 HTTP/网络失败；普通 Doubao HTTP 401/403 也可能落这里，不自动等价于 Cookie 失效 |
| `502 / upstream_stream_error`、`upstream_incomplete_result` | 上游过大/流格式错误/索引错误，或返回翻译数量不足；Worker 过大输出也用前一码 |
| `400 / upstream_rejected`、`content_filtered` | Hy 上游拒绝输入/内容过滤 |
| `502 / upstream_bad_response`、`empty_translation`、`upstream_error`、`sign_in_failed` | Hy 上游格式/空翻译/SSE 业务错误/匿名登录失败 |
| `503 / configuration_error` | Worker 缺失或无效 secret / env；仅访问健康路由不触发该检查 |

插件登录提示头由 [makeFailure](../src/plugin-kit.mjs) **按 code 集合**添加：Doubao `cookie_missing / cookie_invalid / upstream_auth_error`，Hy `device_id_missing / sign_in_expired` 返回 `X-Magpie-Sign-In: expired`。Hy `sign_in_missing` 当前虽为 401，却不在该集合，故没有该头。Worker 从不增加该宿主专用头。

一个细节：插件先生成错误 body 再覆盖过期登录的 HTTP status。因此由上游 502 映射而来的 `upstream_auth_error`，最终可能是 **HTTP 401 + `error.type: "api_error"`**，而不是重新计算成 `authentication_error`。客户端应结合 HTTP status、稳定 `error.code` 和登录提示头，不只匹配 message 或 type。

## 11. curl 示例

以下只展示 Worker 客户端用法，域名和 Key 均为占位；插件客户端应使用宿主提供的入口和模型配置。示例不发真实请求。假设本地 shell 已设置自己的 `LINGOSTACK_API_KEY`，不把上游 Cookie 放入这些命令。

### Doubao：显式目标与纯文本

```sh
curl -sS 'https://lingostack.example.com/v1/chat/completions' \
  -H "Authorization: Bearer ${LINGOSTACK_API_KEY}" \
  -H 'Content-Type: application/json' \
  --data-raw '{"model":"doubao-translation","target_lang":"zh","messages":[{"role":"user","content":"Hello, world!"}]}'
```

### Hy：使用旧别名并保留粤语目标

```sh
curl -sS 'https://lingostack.example.com/v1/chat/completions' \
  -H "Authorization: Bearer ${LINGOSTACK_API_KEY}" \
  -H 'Content-Type: application/json' \
  --data-raw '{"model":"hy","target_lang":"yue","messages":[{"role":"user","content":"How are you today?"}]}'
```

### Doubao：独占行 %% 分 cue，保留 cue 内换行

```sh
curl -sS 'https://lingostack.example.com/v1/chat/completions' \
  -H "Authorization: Bearer ${LINGOSTACK_API_KEY}" \
  -H 'Content-Type: application/json' \
  -H 'x-doubao-target-lang: ja' \
  -H 'x-doubao-context-mode: subtitle' \
  -H 'x-doubao-scene: 2' \
  --data-raw '{"model":"doubao-translation","messages":[{"role":"user","content":"First cue.\nSecond line in the same cue.\n%%\nNext cue."}]}'
```

### SSE：已缓冲完整译文，附零值 usage 帧

```sh
curl -N 'https://lingostack.example.com/v1/chat/completions' \
  -H "Authorization: Bearer ${LINGOSTACK_API_KEY}" \
  -H 'Content-Type: application/json' \
  --data-raw '{"model":"hy-translation","target_lang":"en","stream":true,"stream_options":{"include_usage":true},"messages":[{"role":"user","content":"你好，世界！"}]}'
```

## 12. 进一步核对

- 行为与回归约定：[CONTRACT](../CONTRACT.md)。
- HTTP / 严格能力适配：[protocols](../src/protocols.mjs)、[plugin-kit](../src/plugin-kit.mjs)、[Worker 入口](../worker/src/worker-entry.mjs)。
- 上游请求、Cookie、重试：[Doubao](../src/doubao.mjs)、[Hy upstream](../src/hy/upstream.mjs)。
- 目标语言、拆分与限制：[lang](../src/lang.mjs)、[Hy langs](../src/hy/langs.mjs)、[units](../src/units.mjs)、[limits](../src/limits.mjs)。
- 凭据轮换、部署、排障与版本更新：[运维指南](OPERATIONS.md)；本地校验与架构：[开发指南](DEVELOPMENT.md)。
