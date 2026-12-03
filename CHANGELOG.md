# Changelog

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
