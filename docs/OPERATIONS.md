# LingoStack 部署、迁移与运维

[English](OPERATIONS.en.md) · [项目入口](../README.md) · [Worker 入门](../worker/README.md) · [接口参考](API.md)

## 1. 选择部署方式

- **仅在 magpie 内使用**：安装 `github:LINKKDON/lingostack`，使用宿主管理的认证；不必部署 Worker，也无需 Worker API Key。
- **供通用 OpenAI 客户端或自有服务调用**：部署 Worker，为 `/v1/models` 与 `/v1/chat/completions` 设置独立 API Key。客户端 Base URL 通常填写 `https://<worker-host>/v1`，直接 HTTP 请求则使用完整路径 `/v1/chat/completions`，避免拼出重复的 `/v1/v1`。
- **只需匿名 Hy**：无需豆包 Cookie，但 Worker API Key 仍必需。匿名设备登录不等于无限额度、匿名网络来源或无数据处理。

项目没有内置按用户配额、API Key 列表轮换、持久任务队列或服务级 SLA。共享一个 API Key 的调用者共享服务访问能力；需要公网多租户服务时，应另行设计访问控制、配额、速率与费用保护，而不是只依赖 CORS。

## 2. 变量、凭据与本地开发

本地开发从仓库根目录开始：

```sh
npm --prefix worker ci
cp worker/.dev.vars.example worker/.dev.vars
# 在本地编辑 worker/.dev.vars：API_KEY 必填，使用 Doubao 再填 DOUBAO_SESSION_ID
npm --prefix worker run dev
```

`.dev.vars` 已被 Worker 的忽略规则排除，但忽略规则不保护复制到其他目录的文件、截图、终端输出或既往 Git 历史。示例文件不含真实值；不要取消忽略真实凭据文件，也不要用 `git add -f` 提交它。

线上使用 Cloudflare Secrets，而不是把 `API_KEY` 或 Cookie 写入受版本控制的 `vars`：

```sh
cd worker
npx wrangler login
npx wrangler secret put API_KEY
# 仅 Doubao 模型需要：
npx wrangler secret put DOUBAO_SESSION_ID
npm run build
npm run deploy
```

上面包含显式登录及部署命令；阅读或修改文档本身不执行这些操作。对已有 Worker，`wrangler secret put` 本身也会创建并立即部署新版本，并非只做本地准备；使用渐进发布时先查阅官方版本化 Secret 命令并安排发布。API Key 请用密码管理器等生成的独立随机值，至少 16 字符且不含空白；长度校验本身不保证随机性。完整变量含义见[接口参考](API.md)与 [Worker 配置表](../worker/README.md#配置变量)。`keep_vars` 处理同一 Worker 的面板普通变量保留，不负责在不同 Worker 间复制 Secrets、路由或配置。

参考：[Cloudflare Secrets](https://developers.cloudflare.com/workers/configuration/secrets/) · [Wrangler 本地环境变量](https://developers.cloudflare.com/workers/local-development/environment-variables/)。

## 3. 最小上线验证

将 `WORKER_URL` 设为不带末尾 `/v1` 的 Worker origin，`API_KEY` 设为自己配置的值。避免在共享终端或日志中展开密钥；示例调用真实上游会传送正文并可能计入服务使用量。

```sh
curl --fail-with-body "$WORKER_URL/health"
curl --fail-with-body "$WORKER_URL/v1/models" \
  -H "Authorization: Bearer $API_KEY"
curl --fail-with-body "$WORKER_URL/v1/chat/completions" \
  -H "Authorization: Bearer $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"model":"hy-translation","target_lang":"zh","messages":[{"role":"user","content":"Hello."}]}'
```

1. `/health` 不鉴权，只证明 Worker 处理请求，**不验证上游、API Key 或 Cookie**。
2. `/v1/models` 返回目录，不探测所列模型当前是否可用。
3. 再分别以需要的 Doubao/Hy 模型发起短文本翻译，确认语言、内容和状态。
4. 用错误 API Key 验证 `401`；按需要验证 `stream: true` 与 `%%` 回填。SSE 需等待整次翻译完成，客户端超时应留出足够时间。
5. 最后在真实客户端检查 Base URL、模型、超时和代理链；仅 curl 成功并不代表客户端配置正确。

## 4. 部署配置与升级切流

| 对象 | 配置值 | 核对要点 |
| --- | --- | --- |
| GitHub 仓库 | `LINKKDON/lingostack` | remote、安装源与自有自动化链接指向本仓库 |
| 插件包 | `lingostack` | 避免重复启用多份安装；升级前备份宿主设置 |
| Worker 包 | `lingostack-worker` | 本地包名不代表线上服务已经部署 |
| Wrangler 目标 | `lingostack` | 核对名称、账号与环境；其他目标的配置不会自动复制 |
| Doubao / Hy 主模型 | `doubao-translation` / `hy-translation` | 客户端按模型目录选择；provider、环境变量与上游账户独立配置 |

```sh
git remote set-url origin https://github.com/LINKKDON/lingostack.git
```

[Cloudflare 的 workers.dev 规则](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/)使用 Worker 名生成地址：新目标默认是 `https://lingostack.<account-subdomain>.workers.dev`。更改本地 `name` 不是复制线上资源的操作。

- 先保留旧服务和客户端配置，记录 Secrets **名称**、vars、绑定、routes、自定义域名及部署版本；明文值通过私密渠道管理。
- 为新目标单独配置 Secrets/vars，并先通过新地址测试。`wrangler secret put` 和 `deploy` 均针对所选名称/环境执行；先确认配置与账号。
- 自定义域名与路由单独切换，不假定同一域名可同时绑定两个目标。切换前保留回滚指向及旧服务所需配置。
- 验证鉴权、模型目录、实际翻译、SSE、错误与客户端设置后再切流；观察限流和费用后再决定旧服务退役时间。
- 插件升级后核对宿主中的模型选择、凭据与选项；必要时重新配置或登录，上游账户无需因软件升级重新创建。

## 5. 常见故障定位

| 表现 | 先检查 | 处理方式 |
| --- | --- | --- |
| `503 configuration_error` | Worker 的 API Key 格式；Doubao 请求是否配置 Cookie | 在正确名称/环境下设置 Secret；Hy 不需要豆包 Cookie |
| `401` | Worker Key 是否匹配；或错误码是否表示上游身份失效 | 区分客户端 Key 与 Cookie，不要只看到 401 就换两者 |
| `400` / `404` | `error.code`、模型、路径、目标语言、请求字段 | 对照[接口参考](API.md)；这是翻译接口，不是通用聊天服务 |
| `413` | HTTP 字节、UTF-16 字符、单元/批次四类约束 | 在客户端分段；仅提高客户端超时不解决容量错误 |
| `429` | 选用的上游是否限流 | 降低并发/频率，遵循返回的 Retry-After（如有），不要立即循环重试；Hy 的 429 已在内部退避重试 3 次，Doubao 的普通 429 重试 2 次（风控配额码不重试），返回的 Retry-After 可能是合成值 |
| `499` / `504` | 客户端/反向代理超时与请求取消 | 分清主动取消与上游超时，缩小请求再复现 |
| `502` | 上游返回、原始响应/译文字节上限、格式变化 | 保存脱敏错误码与时间，短文本复测，不直接断定凭据过期 |
| `/health` 成功但翻译失败 | 配置与上游链路 | 健康路由不检查这些依赖，必须做实际翻译探测 |
| SSE 无即时文字 | 完整翻译尚未结束 | 项目是完成后封装 SSE，并非上游 token 直通 |
| 浏览器跨域失败 | CORS 预检、自定义头、额外代理配置 | 支持头见接口参考；CORS 不是身份认证或 IP 防火墙 |

## 6. 日常管理与数据处理

- **凭据轮换**：Worker 只校验一个 `API_KEY` 值；更新它后未同步的客户端会认证失败。安排切换窗口；Cookie 更新在所用 Worker/插件身份上分别完成，避免把服务 Key 当作 Cookie。
- **数据最小化**：正文发送到选用上游，Worker 还由 Cloudflare 处理请求。匿名 Hy 仍使用设备身份/token；不要把无账号模式宣传为无追踪或无第三方处理。
- **日志策略**：项目没有内置翻译历史数据库，但宿主、Wrangler、Cloudflare、代理、客户端与上游可能各自产生日志。检查自己的日志/保留/地区配置，不宣称整条链路零记录。
- **监控**：按状态、延迟和脱敏错误码观察；Worker 响应的 `x-request-id` 可关联单次请求。避免记录 Authorization、Cookie、匿名 token 或全文。
- **回滚**：保留已验证的 Git 提交与部署配置。代码回退不自动恢复已更改的 Secrets、路由与客户端 URL；按各层分别恢复并重新探测。
- **报告问题**：注明版本/提交、插件或 Worker、模型、目标语言、请求大小、错误码、脱敏复现与预期/实际；不要附凭据。安全问题先询问私密联系渠道，不在公开 Issue 发布可利用细节或敏感材料。

部署前阅读[免责声明](../DISCLAIMER.md)、[LICENSE](../LICENSE)和 [NOTICE](../NOTICE)。本指南是运维说明，不承诺上游可用性、翻译正确率或收费额度。
