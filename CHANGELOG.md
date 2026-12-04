# Changelog

## Unreleased

- Doubao 主模型统一使用 `doubao-translation`（显示名 `Doubao Translation`），与 `hy-translation` 风格一致；默认值、模型目录和示例同步，旧 `doubao-ai-translation` / `doubao-ai` 仅作兼容输入。
- 四份 README 直接使用「译栈 · LingoStack」介绍项目，移除品牌变更历史；部署说明改为日常配置与升级切流，并同步指南和免责声明链接。
- Worker 模型别名仅接受自有属性，`__proto__` / `constructor` 等非法模型返回 404，且不请求上游。

- 项目更名为「译栈 · LingoStack」，仓库与插件安装地址迁至 `LINKKDON/lingostack`；根包为 `lingostack`，Worker 包为 `lingostack-worker`，Wrangler 部署名为 `lingostack`。保留供应商、模型、账户标识和环境变量兼容性。
- 新增中英文完整免责声明与 README 摘要，补充凭据与数据处理、上游变化、翻译复核、费用和责任边界；记录 Worker 更名后的独立迁移与客户端切换步骤。
- 整体完善项目文档：四份 README 增加选型、导航、请求示例与排障；新增中英 API/配置参考、架构开发指南和部署运维指南，补充本地链接/锚点及 JSON 示例校验，将旧评审标为历史快照。
- 修复普通英文标题被误作翻译指令剥离、Hy 将源语言误作目标语言，以及字幕回填切开 Unicode 代理对的问题。
- Hy 语言别名只接受自身映射项，原型属性不再作为目标语言码；补充输入边界回归。
- 加强插件请求体与 Hy 上游响应的有界读取，统一 Worker 两供应商的译文大小限制。
- 隔离 Hy 共享匿名登录与各调用者的取消生命周期；翻译池首次失败后停止派发并取消在途工作。
- 修复 Worker Hy 取消/超时分类、豆包账户服务故障与身份过期的区分、Hy 网络与 5xx 共用重试预算，并清理 SSE reader。
- 完整重写根目录与 Worker 的中英文 README，中文默认；同步内部契约与插件展示文案。
- 新增离线边界回归并重新生成 Worker；保留零运行时依赖。

## 0.8.0

- **破坏性：移除 OpenAI Responses 与 Anthropic Messages 兼容层**。只剩 `POST /v1/chat/completions`
  （magpie、Read Frog、Cherry Studio 与 Worker 都只用它）；`/v1/responses`、`/v1/messages` 现在返回 400。
  `src/protocols.mjs` 从 501 行降到约 300 行。
- 新增 `src/limits.mjs`：请求体、字符、单元、批次、并发等全部数值与模型表集中为唯一事实源，
  插件、Worker、README、CONTRACT 都从这里取值。
- 新增 `test/docs.test.mjs`：直接比对 README / worker README 的限制表与 `limits.mjs`，数值漂移即失败；
  同时断言文档不再出现已删除的两个协议。
- 新增 `src/plugin-kit.mjs`：抽出两个供应商重复的选项解析、loader 请求闸门、失败响应、认证客户端缓存、
  超时/取消信号合并；`index.mjs` 与 `hy/plugin.mjs` 各自删掉一份拷贝。
- 清理 8 个只在本模块内使用的多余 `export`（`PROVIDER`、`BASE_ORIGIN`/`EXTENSION_VERSION`/`USER_AGENT`、
  `HY_BASE`/`HY_SCENE`/`signInExpired`、`HY_LANG_NAMES`）。
- 修正 worker/README 一处漂移：`上游响应体 512 KiB` 实际并不存在，响应总量上限是 256 KiB。
- 文档改为中英双语：`README.md` / `worker/README.md` 为简体中文（默认），`README.en.md` /
  `worker/README.en.md` 为英文，顶部互相链接；`test/docs.test.mjs` 同时校验两种语言。
- 重写根 README 版式并修正 worker/README 的多处事实错误（Hy 支持、目标语言口径、`DOUBAO_SESSION_ID`
  的必需性、错误码补全）。
- 致谢更正：只有豆包翻译内核源自 mu-zi-lee/magpie-doubao-translate，Worker 形态为本仓库自有。
- 版本同步到 0.8.0；测试 223 项、Worker 回归 100 项，`worker.js` 40,784 B / gzip 15,649。

## 0.7.2

- 响应里的 `model` 改为回显客户端传入的 id（`hy` 就回 `hy`），避免宿主把别名误判成「换成了别的模型」。
- Worker 与插件一致：`hy` 也路由到 Hy 分支，并同样回显请求里的 model。
- 新增 Worker 侧 `hy` 别名用例（100 项回归）。

## 0.7.1

- `hy-translation` 兼容旧模型 id `hy`：宿主缓存了改名前的模型列表时不再 404。
- 模型解析按 `/`、`:`、`@`、`#` 与空白切分后取段匹配，`txhy-translate/hy-translation` 一类前缀写法直接可用。
- 404 文案带上实际收到的 model 串（`(received "…")`），便于定位宿主传入的写法。

## 0.7.0

- 新增 `txhy-translate` 供应商：腾讯混元翻译，匿名 `deviceId` 登录，无需账号；
  复用豆包内核的协议渲染、指令剥离、分批与 `%%` 保真。
- 一个包注册两个 provider（`doubao-translation`、`txhy-translate`），
  两者 config/auth/loader 独立；Hy 的数值选项使用 `hy*` 前缀，不与豆包同名键冲突。
- Hy 改为单元级并发（默认 4，可配 1–16）：上游无批量接口，批结构只用于体积校验；网络异常与上游 5xx 重试一次。
- Worker 的 `/v1/chat/completions` 按 `model` 分派：`hy-translation` 与豆包共用同一路径，`/v1/models` 同时列出两者。
- 两个入口都不在构造期抛错：非法数值与空白选项回落默认值，非法目标语言保留到请求期返回 400。
- `NOTICE` 记录 Hy 实现参考的 MIT 来源（cdredfox/magpie-hy-translate, 29b4438）。
- 版本与 Worker 同步到 0.7.0；CI 递归检查 `src` 下全部 `.mjs`。

## 0.6.1

- 修正 Worker 请求体上限（64 KiB → 256 KiB）与每请求随机 `tea_uuid`/`web_tab_id`，
  对齐插件与 Worker 的模型解析、并发与 499 语义。
