# 译栈 · LingoStack 开发契约

使用与部署边界见[免责声明](DISCLAIMER.md) / [Disclaimer](DISCLAIMER.en.md)；许可与来源署名以 [LICENSE](LICENSE) 和 [NOTICE](NOTICE) 为准。

本文件记录共享内核、magpie 插件与 Worker 的行为约束。具体导出签名以源码为准；修改行为时同时更新测试与用户文档。历史审查见提交记录，避免把旧实现描述当成永久规则。

## 结构与运行环境

- 根包是 magpie 插件：入口 `src/index.mjs` 分别导出豆包与 Hy 插件函数，宿主负责模型发现与客户端鉴权。
- `worker/src/worker-entry.mjs` 是独立 HTTP 外壳；`worker/worker.js` 由 `worker/scripts/build.mjs` 生成，禁止手工维护第二份内核。
- 使用 ESM、标准 Web API 和 Node 内置模块；开发测试使用 Node ≥24，magpie 宿主使用 Bun。保持零运行时 npm 依赖。
- Worker 依赖图中不应包含 `node:` 模块；构建脚本对此做检查。
- 凭据从宿主 `getAuth()` 或 Worker 环境绑定读取，不扫描宿主凭据文件，不记录 Cookie、token 或 API Key。

## 模块职责

| 模块 | 职责 |
| --- | --- |
| `src/limits.mjs` | 公共大小、批次、并发上限与模型展示常量 |
| `src/throttle.mjs`、`src/hy/throttle.mjs`、`src/doubao-throttle.mjs` | 进程级在途上限、起步间隔与 429 退避重试；Hy 与豆包各用自己的参数 |
| `src/memo.mjs`、`src/hy/memo.mjs`、`src/doubao-memo.mjs` | 短文本内存缓存与同文请求合并，只在进程内存中，不落盘 |
| `src/batch-pool.mjs`、`src/doubao-translate.mjs` | 批次并发池（失败后停止出队并取消同级）与豆包单元的去重、缓存和调度 |
| `src/errors.mjs` | `ServiceError`、公开错误封装、取消与超时分类 |
| `src/plugin-kit.mjs` | 插件选项、请求读取、信号组合、客户端缓存与失败响应 |
| `src/protocols.mjs` | Chat Completions 输入适配与 JSON/SSE 渲染 |
| `src/lang.mjs` | 豆包语言名/代码、明确指令剥离与目标语言优先级 |
| `src/units.mjs` | 文本/字幕单元、批次规划、分隔符保留与回填 |
| `src/doubao.mjs` | Cookie 规范化、账户查询、豆包翻译传输与响应解析 |
| `src/hy/langs.mjs` | Hy 的 38 个原生语言代码与别名 |
| `src/hy/upstream.mjs` | 匿名登录生命周期、Hy 传输与响应解析 |
| `src/index.mjs`、`src/hy/plugin.mjs` | 各自插件 hooks、选项、翻译任务调度 |
| `worker/src/worker-entry.mjs` | Worker 路由、鉴权、环境选项、响应头与错误处理 |

## 请求与语言

1. 翻译接口只实现 `POST /v1/chat/completions`，不是通用聊天模型服务。插件其他协议路径返回 400；Worker 未知路由返回 404。
2. 翻译最后一条 user 的纯文本；system/developer 文本只用于识别目标语言。历史 assistant 内容不拼入正文。
3. 明确目标优先级：显式 `target_lang` / `x-doubao-target-lang` → user 首行翻译指令 → system/developer 提示 → 配置兜底。显式语言无效时返回 400，不静默换语言。
4. 只剥离结构明确且其后仍有非空正文的翻译指令；普通标题、单行指令样文本应保留。源语言名称不得覆盖目标语言。
5. Hy 必须保留 `yue` 与 `zh-TR` 的区别，而不是先经豆包归一化丢失它们。别名表查询只接受自身映射项，映射结果必须是语言代码字符串。
6. 语言覆盖中的“180”指 Read Frog 目标标签覆盖，不是 180 个互不相同的代码；豆包去重为 178 个代码，Hy 原生为 38 个代码。

## 文本完整性与分批

- 独占一行的 `%%` 是本地分隔符，保留其位置与换行，不将该分隔符单元交给上游翻译。
- 豆包支持 `default`、`subtitle`、`subtitle-context`。最后一种按句子合并字幕 cue，再将译文分配回原 cue；比例回填是启发式，不承诺语义逐词对齐。
- Hy 保留普通分行与分隔符，不执行豆包的字幕句子缝合。
- 回填应保持 Unicode 完整，切点不得拆开 UTF-16 代理对。源/译文长度不同时，宁可允许空片，也不丢字或产生孤立代理项。
- 字符限制按 JavaScript UTF-16 码元计算，字节限制按实际 UTF-8/传输字节计算。二者是不同约束。
- 单元和批次约束以 `LIMITS` 为准；Hy 每个单元一次 HTTP 请求，批次规划只用于容量检查，不代表上游有批量接口。

## I/O、取消与资源生命周期

- 大小约束必须在实际读取过程中执行，不只在 `request.text()` / `res.json()` 完整分配之后检查。
- 上游响应原始字节、累计译文与 Worker 最终译文是不同边界，分别限制；JSON 与 SSE 都要覆盖。
- reader 无论成功、异常、超限还是 `[DONE]` 提前结束，都应清理并释放；不能把连接自然关闭当成唯一清理方式。
- 每个请求有独立的客户端取消与超时生命周期；预先取消时不发起新的上游工作。
- 翻译池首次失败后停止领取后续单元/批次，取消兄弟任务并等待收尾；对外保留最先发生的失败原因，而不是清理引发的取消错误。
- Hy 匿名身份在插件身份缓存或 Worker isolate 内复用。single-flight 登录有独立且有界的生命周期；某个请求取消不能让其他仍在等待的请求一起失败，各等待者也应能立即取消自己的等待。

## 错误与重试

- 客户端取消为 `499 request_cancelled`；上游/任务超时为 `504 upstream_timeout`。客户端取消状态优先，不将常规取消包装成 `500 internal_error`。
- 只有明确身份失效才提示重新登录。账户接口网络失败、5xx 与格式异常不应宣称 Cookie 过期。
- 豆包的网络/5xx 共用 `maxRetries` 预算；Hy 的网络/5xx 共用一次重试预算。401/403 匿名身份刷新另有一次预算；400 不因网络重试策略反复发送；429 只由节流器按退避重试（Hy 最多 3 次，豆包普通 429 最多 2 次，豆包风控配额码不重试）。
- 取消与超限错误是最终错误，不应被当作普通网络波动重试。
- 供应商错误码允许不同，但两种外壳应遵守相同取消、大小限制和公开错误分类约束。错误文案应中性或标注正确供应商。
- SSE 响应是翻译完成后封装的兼容输出，不声称上游翻译逐 token 直通。usage 为兼容字段，不代表真实计费 token。

## 有意保留的外壳差异

- 插件请求体 2 MiB，Worker 请求体 256 KiB；Worker 需要独立 API Key，豆包额外需要 Cookie，Hy 匿名使用无需豆包 Cookie。
- Worker 有 HTML/YAML 包裹输入守卫；插件没有相同守卫。
- Worker 不支持字段的校验清单比插件短；不要把“兼容 Chat Completions”写成完整支持 OpenAI 能力。
- Worker 只公开 `/health`、`/v1/models`、`/v1/chat/completions` 与 OPTIONS。`/health` 和 OPTIONS 不鉴权，模型列表与翻译鉴权。
- 两家插件的数值选项实际属于同一包级对象，Hy 使用 `hy*` 键避免污染豆包；构造期无效数值回落默认，语言校验留在请求期。
- Worker 超时固定；豆包并发由 `DOUBAO_MAX_CONCURRENCY`（1–4）、Hy 并发由 `HY_MAX_CONCURRENCY`（1–8）调整，具体键与默认值见四份 README。

## 变更验收

1. 运行 `npm test`，保持现有功能回归并加入修复问题的公开入口测试。
2. 运行 `npm --prefix worker run build`，生成产物、Worker 回归、大小预算都需通过。
3. 运行 `node worker/scripts/build.mjs --check`、`git diff --check` 与修改源码的语法检查。
4. README 数值测试只能证明文档和常量一致；应搭配真实超限、取消、重试、输出完整性行为测试。
5. mock 上游测试与真实服务验证分开记录，不将离线成功写成线上可用性/性能测量。
6. 提交、推送前交独立审查角色核对最终 diff、测试与生成产物；有整改后重新审查。不要用作者自查替代独立审查。
