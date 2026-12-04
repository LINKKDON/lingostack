# 历史项目评审：优化项、可简化点与可维护性

> 本文是更名前的历史快照，并非 LingoStack 当前版本的状态说明。下文的行数、测试数、体积、性能预期和待办仅对应当时的评审，后续修复已使部分结论失效。当前能力、限制和维护契约以 [README](../README.md)、[CONTRACT](../CONTRACT.md) 与可执行测试为准。

> 基线：`main` @ `ff4973a`（0.7.2）。数据均为实跑或静态统计，非估算。

## 落地情况（0.8.0）

第 1、2 周已完成，并顺带删掉了 Responses / Anthropic 兼容层：

- `src/limits.mjs`（52 行）成为全部数值与模型表的唯一事实源；`test/docs.test.mjs` 比对 README 表，漂移即 CI 失败。
- `src/plugin-kit.mjs`（108 行）收拢 `pickInt`/`pickString`/`timeoutSignal`/`combineSignals`/`makeFailure`/`createClientCache`/`readAdaptedRequest`；`index.mjs` 464→400 行、`hy/plugin.mjs` 456→408 行。
- `src/protocols.mjs` 501→342 行，只留 OpenAI Chat Completions。
- 清理 8 个多余 `export`；版本 0.8.0；测试 220 项、Worker 100 项，`worker.js` 40,784 B。
- 当前行数：`doubao.mjs` 800、`lang.mjs` 532、`units.mjs` 463、`index.mjs` 400、`protocols.mjs` 342、`hy/plugin.mjs` 408、`hy/upstream.mjs` 301、`plugin-kit.mjs` 108、`hy/langs.mjs` 102、`errors.mjs` 77、`limits.mjs` 52。

## 摘要

| 优先级 | 事项 | 收益 | 成本 |
| --- | --- | --- | --- |
| P0 | 把上限/模型 id 收敛到单一常量模块，并加文档一致性测试 | 消除已经发生过 3 次的文档漂移 | 半天 |
| P0 | 抽出插件与 Hy 重复的 `parseOptions` / `failure` / `loader` 骨架 | 少一份逻辑，两供应商行为天然对齐 | 半天 |
| P1 | `src/doubao.mjs`（800 行）按职责拆分 | 可读性与改动半径 | 1 天 |
| P1 | Hy 并发默认值按上游实测调优，并加相同文本合并 | 长字幕提速 30%+ | 1 天 |
| P2 | 清理 8 个未使用导出、统一错误文案 | 减噪 | 1 小时 |

## 一、现状度量

| 指标 | 数值 |
| --- | --- |
| 受版本控制文件 | 41 |
| 源码总量 | `src/` 3,690 行 + `worker/src/worker-entry.mjs` 492 行 |
| 最大单文件 | `src/doubao.mjs` 800 行 |
| 测试总量 | `test/*.mjs` 4,185 行 + `worker/test-hardening.mjs` 1,363 行 |
| 用例数 | 插件 230、Worker 100 |
| Worker 产物体积 | 39,283 B（上限 45,000），gzip 15,147 B |
| 运行时依赖 | 0 |

模块行数：`doubao.mjs` 800、`lang.mjs` 532、`protocols.mjs` 501、`index.mjs` 464、`units.mjs` 458、`hy/plugin.mjs` 456、`hy/upstream.mjs` 300、`hy/langs.mjs` 102、`errors.mjs` 77。

## 二、性能优化

### 2.1 Hy：并发是唯一线性杠杆

上游 `/api/v1/translate` 一次只收一段 `source_text`，没有批量接口，所以吞吐 ≈ `并发 × 单段延迟⁻¹`。当前默认 4（`src/hy/plugin.mjs` `DEFAULTS.hyMaxConcurrency`），可选 1–16。

建议：

1. **按实测调默认值**。匿名会话的限流阈值未知，先在 4 / 8 / 12 三档各跑 200 段、记录 429 率与 P95；把「无 429 的最大档」写进默认值，并在 README 标注实测日期。不要凭感觉调到 16。
2. **相同文本合并（coalescing）**。字幕与整页翻译里重复句很常见（片头、口头禅、导航栏）。用 `Map<text, Promise>` 在单请求内去重，命中率通常 5–15%，零额外风险。
3. **失败重试加抖动**。当前 5xx/网络异常立即重试一次；并发高时容易同时重试造成二次拥塞。加 100–300ms 随机退避即可。
4. **连接复用**。插件宿主是长驻进程，`fetch` 默认复用连接；Worker 侧由运行时管理。无需改动，但不要在每次请求新建 `fetch` 包装。

不建议：把单元池改成「批内并行 + 批间串行」——批只是体积校验的产物，当前实现已是全局单元池，改动无收益。

### 2.2 豆包：瓶颈在批大小与上游 RTT

- 每批上限 50 条 / 10,000 字符、最多 4 批，并发 4。对 200 条字幕，理论 4 批并行、每批 2 次 RTT（提交 + 流读完）。
- 可调项：`maxChars`（默认 800，仅影响缝合断句）与 `scene`。`scene` 选错会显著影响质量而非速度。
- 解析层：SSE 逐帧 `JSON.parse` 是主要 CPU 开销，但单请求文本量小，实测不构成瓶颈；不要为此引入流式增量解析。

### 2.3 Worker

- 冷启动体积 39 KB，接近 45 KB 上限。任何新特性前先看 `check-size.mjs`；优先删代码而不是加依赖。
- Hy 身份按 isolate 复用（`hyAuth()` 单例），避免每请求登录；豆包 Cookie 从环境变量读，无额外开销。

## 三、可剔除与可简化

### 3.1 未使用导出（8 个）

| 位置 | 符号 | 处理 |
| --- | --- | --- |
| `src/index.mjs` | `PROVIDER` | 无外部引用；改为内部常量或删 |
| `src/doubao.mjs` | `BASE_ORIGIN`、`EXTENSION_VERSION`、`USER_AGENT` | 内部常量，去掉 `export` |
| `src/hy/upstream.mjs` | `HY_BASE`、`HY_SCENE`、`signInExpired` | 前两个内部化；`signInExpired` 若测试不用则删 |
| `src/hy/langs.mjs` | `HY_LANG_NAMES` | 经 `hyLanguageList()` 用于 400 消息，保留（仅去掉多余 `export` 亦可） |

去 `export` 不影响行为，纯粹缩小公开面。

### 3.2 重复骨架

`src/index.mjs` 与 `src/hy/plugin.mjs` 各有一份结构几乎相同的：

- `parseOptions`（默认值 + 数值夹取 + 非法值处理）；
- `failure()`（`ServiceError` → 401 + `X-Magpie-Sign-In`）；
- `loader` 的 `baseURL/apiKey/headers` 组装；
- 客户端缓存（`CLIENTS` Map + 上限）。

抽成 `src/plugin-kit.mjs`：`parseNumericOptions(raw, spec)`、`authFailure(error, provider)`、`makeLoader(...)`、`makeClientCache(limit)`。预计净减 120–150 行，且两供应商的边界行为不会再分叉。

### 3.3 可删/可降级

- **三种协议**：Chat Completions 是主路径，Responses / Anthropic 是兼容层（`protocols.mjs` 约 200 行）。若确认无宿主使用，可降级为「仅 Chat + 明确 400」；否则保留，但把适配器拆到 `src/protocols/` 下三个文件。
- **`HY_LANG_NAMES`**：已在用（拼 400 错误里的语言清单），保留；只把它从公开导出面移出即可。
- **`worker/test-hardening.mjs` 1,363 行**：不是删，而是按「鉴权 / 分派 / 协议 / Hy / 错误」拆成 5 个文件，否则后续定位成本持续上升。

## 四、可维护性

### 4.1 单一事实来源（最高优先）

同一个数字现在至少存在于三处：源码常量、根 README 表格、`worker/README.md` 表格，外加 `CONTRACT.md`。已经因此漂移过三次（语言数 141→180、版本 0.6.0、请求体 64 KiB）。

建议：

1. 新建 `src/limits.mjs`，导出 `LIMITS = { bodyBytes, requestChars, unitChars, units, batchSize, batchChars, batches, hyMaxChars }` 与 `MODELS`；
2. 插件、Worker、`check-size.mjs` 全部从这里读；
3. 加一条文档测试：从 README 的表格里正则提取数字，与 `LIMITS` 比对，不一致就 fail。

### 4.2 模块边界

`src/doubao.mjs` 800 行承担五件事：请求构造、扩展伪装、三引擎分派、Cookie 解析、账号信息与重试。建议拆为：

- `src/doubao/request.mjs`（URL/参数/头）
- `src/doubao/engines.mjs`（三引擎差异）
- `src/doubao/session.mjs`（Cookie 与账号信息）
- `src/doubao.mjs`（编排，保留对外导出）

拆分只搬代码、不改行为，用现有 230 条测试兜底；一次拆一个文件，每步跑全量。

### 4.3 契约与类型

`CONTRACT.md` 是这套代码最有价值的资产——它让「插件与 Worker 行为一致」可验证。可再进一步：

- 给核心结构加 JSDoc `@typedef`（`TranslateRequest`、`UnitPlan`、`ServiceError`），编辑器即可提示；
- 在 CI 里跑 `node --test` 的同时跑 `tsc --checkJs --noEmit`（可选，零依赖用 `npx -y typescript`）。

### 4.4 CI 缺口

现有 CI 已覆盖：语法检查、插件测试、Worker 构建 + 回归 + 体积守卫。缺：

- `worker/test-hardening.mjs` 已随 `npm run build` 在 CI 跑；缺的是**失败可见性**（CI 只有一步，出错难定位）；
- 没有 README/常量一致性测试（见 4.1）；
- 没有 `npm pack --dry-run` 冒烟（`files` 字段曾漏 `NOTICE`）；
- 没有格式检查。建议加 `prettier --check`（devDependency，不进运行时）。

### 4.5 版本与发布

版本号存在四处：根 `package.json`、`worker/package.json`、`worker/package-lock.json` 两行、`worker/README.md` 版本行。已有测试保证前两者一致，但没有保证 README。建议由 `scripts/bump.mjs` 一处输入、四处改写，并在 CI 校验 README 版本行。

### 4.6 做得好的地方（保持）

- 零依赖 + 单文件产物，部署与审计成本极低；
- 每个修复都带回归用例（230 + 100），且用例断言的是行为而非实现；
- `CONTRACT.md` + 双形态差异表，把「不一致」变成显式契约；
- 提交信息用 conventional commits，历史可读。

## 五、建议路线

| 阶段 | 内容 | 验收 |
| --- | --- | --- |
| 第 1 周 | `src/limits.mjs` + 文档一致性测试 + 清理 8 个导出 | 改一个上限只需改一处，CI 拦截漂移 |
| 第 2 周 | `plugin-kit.mjs` 抽公共骨架 | 净减 120 行，230 条测试全绿 |
| 第 3 周 | 拆 `doubao.mjs`、拆 `test-hardening.mjs` | 单文件 ≤ 400 行，行为不变 |
| 第 4 周 | Hy 并发实测 + coalescing + 抖动 | 长字幕 P50 提升 ≥ 30%，429 率不升 |

## 六、明确不做

- 不引入 TypeScript 编译步骤（保持零构建、零依赖）；
- 不做多轮对话 / 工具调用 / 结构化输出（与上游能力不符）；
- 不做账号池、代理池、验证码绕过（越界且不稳定）；
- 不为「可能有人用」保留无人调用的协议分支——要么有测试与文档，要么删。
