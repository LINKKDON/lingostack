# LingoStack 开发与架构指南

[English](DEVELOPMENT.en.md) · [项目入口](../README.md) · [接口参考](API.md) · [运维指南](OPERATIONS.md)

## 1. 开发环境与首次检查

使用 Node.js ≥24 与 npm。根包没有运行时 npm 依赖，插件实际运行于 magpie 宿主（Bun）；Node 测试通过并不等于所有宿主版本都已验证。Worker 构建依赖锁定在独立包中。

```sh
git clone https://github.com/LINKKDON/lingostack.git
cd lingostack
npm --prefix worker ci
npm test
npm --prefix worker run build
node worker/scripts/build.mjs --check
git diff --check
```

根目录不需要先执行 `npm install` 才能运行现有测试。`npm --prefix worker ci` 安装开发工具而非共享内核运行时依赖。Worker 本地调试按[运维指南](OPERATIONS.md)配置私有变量后运行 `npm --prefix worker run dev`；该命令使用真实上游时会产生外部请求，与离线测试不同。

## 2. 一份内核，两种外壳

```text
magpie 宿主 → src/index.mjs / src/hy/plugin.mjs → 共享文本处理 → Doubao / Hy 上游
HTTP 客户端 → worker/src/worker-entry.mjs        ↗
                         ↓ 构建
                  worker/worker.js
```

- **插件外壳**：注册 `doubao-translation` 与 `txhy-translate`，从宿主读取认证、包级选项并提供 loader。不要为品牌更名更改已有 provider ID、模型 ID 或虚拟 Base URL。
- **Worker 外壳**：独立的路由、API Key 认证、环境绑定与 CORS，复用共享内核而不是加载插件的 Node 专属入口。
- **生成产物**：`worker/worker.js` 是打包后的单文件 ESM，必须通过构建更新，不手改。构建拒绝 Worker 依赖图中的 `node:` 引用。
- **有意的差异**：两外壳的大小、超时、字段校验、认证方式不同；详见[接口参考](API.md)，不要将“共享内核”理解为所有外层行为完全一致。

模块职责表和行为约束见 [CONTRACT](../CONTRACT.md)。核心修改入口：

| 修改内容 | 主要位置 | 验证重点 |
| --- | --- | --- |
| 请求/响应协议 | [protocols](../src/protocols.mjs)、[Worker 外壳](../worker/src/worker-entry.mjs) | 最后一条 user、文本校验、SSE/JSON 差异 |
| 语言选择 | [lang](../src/lang.mjs)、[Hy 语言表](../src/hy/langs.mjs)、[Hy 插件](../src/hy/plugin.mjs) | 显式参数优先、来源/目标语言区分、`yue` / `zh-TR` |
| 分段与回填 | [units](../src/units.mjs) | 空白、CRLF、`%%`、顺序、Unicode 代理对完整性 |
| 传输与身份 | [Doubao](../src/doubao.mjs)、[Hy 上游](../src/hy/upstream.mjs) | 大小限制、超时、重试预算、登录等待者取消隔离 |
| 大小/并发常量 | [limits](../src/limits.mjs) | 两外壳、公开入口超限测试、四份 README 表格 |
| 包/部署元数据 | [根 manifest](../package.json)、[Worker manifest](../worker/package.json)、[Wrangler](../worker/wrangler.jsonc) | lockfile、图标内嵌值、文档、兼容 ID |

## 3. 回归测试覆盖什么

`npm test` 运行根目录的语言、单元、协议、插件集成、生命周期/取消、文档与打包元数据测试。`npm --prefix worker run build` 依次打包、语法检查、运行 Worker hardening 测试、检查 45,000 字节产物预算；`npm --prefix worker run check` 只验证已提交产物与当前源码完全一致。

测试使用 mock 上游；它们证明代码在给定响应下的行为，不证明真实服务当前可用、语言质量、实际吞吐或限流阈值。真实联调须单独记录环境、日期、样本和脱敏结果，不在 CI 注入个人 Cookie。

增加修复测试时优先覆盖公开 loader 或 Worker fetch 入口，而不是只断言内部 helper：

1. 失败用例应先重现问题，再验证修复后的期望行为。
2. 覆盖取消前后、共享登录的多个等待者、网络与 5xx 共用重试预算。
3. JSON/SSE 都测试原始响应超限；SSE 测试跨 chunk、`[DONE]` 后残余数据与 reader 清理。
4. 文本回填包含短译文、emoji/扩展汉字、CRLF、空行与独立 `%%`。
5. 首次失败后验证兄弟任务取消、后续任务不再出队，且不覆盖最初错误。

## 4. 修改与发布检查表

- [ ] 修改源码、对应回归用例及中英接口说明；常量变更同步四份 README。
- [ ] 保持零运行时 npm 依赖；新增开发依赖只按需进入对应包与 lockfile。
- [ ] 不在日志、测试 fixture、截图、Issue 或 Git 历史中加入真实 Cookie、token、API Key 和原始敏感文本。
- [ ] `npm test`、Worker 完整 build、生成产物 check、`git diff --check` 通过。
- [ ] 用 `npm pack --dry-run --cache /tmp/lingostack-npm-cache` 检查根包内容；包中应含中英 README、免责声明、LICENSE 与 NOTICE。
- [ ] 更新[根变更记录](../CHANGELOG.md)与适用的 [Worker 记录](../worker/CHANGELOG.md)，未发布内容放在 Unreleased；版本更新须同步两个 manifest 与 Worker lockfile。
- [ ] 将最终 diff、测试结果与生成文件交独立审查；整改后重新审查，不用作者自查代替。
- [ ] 只有实际完成的部署/线上验证才标记为完成，不把提交、构建或 dry-run 写成已上线。

[历史评审](ANALYSIS.md)仅供追溯，内含旧指标和已过期建议，不是当前开发契约。许可证与来源署名分别见 [LICENSE](../LICENSE)、[NOTICE](../NOTICE)，使用边界见[免责声明](../DISCLAIMER.md)。
