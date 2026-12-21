# 第二步：PI 模型走设备通道（实现规格）

总设计见 docs/own-device-models.md，通道见 docs/own-device-models-phase1.md。这一步让 A 的 PI 会话直接选 B 的 PI 模型：A 的 Agent 循环、工具、历史都不变，只有「请求模型」这一下经通道交给 B，B 用自己的凭据调用并把事件流传回。

PI 包：`@earendil-works/pi-ai` 和 `@earendil-works/pi-coding-agent` 1.10.0。

## 1. B 端：两个 peer RPC 方法（packages/core/src/devices/，注册到 DeviceHub 的方法表）

两个方法在本机未开放时都回 `not_open`。

### `pi.models`
- 参数：无。
- 结果：`{ piVersion, models: DeviceModel[] }`
  - `piVersion`：`PiRuntime.version`（pi-coding-agent 的 `VERSION`）。
  - `DeviceModel = { provider, id, name, reasoning, input, contextWindow, maxTokens, cost, thinkingLevels, credential: "apiKey" | "subscription" }`
  - 来源：B 的 `modelRuntime.getAvailable()`，按 B 的 `hiddenModels` 过滤（同 `host.ts` 的 `visibleModels`）。不包括设备 provider 自己（`device:` 开头的不转售，防止 A→B→A 绕圈）。
  - `credential`：`modelRuntime.isUsingSubscription(provider)` 为真时是 `subscription`，否则 `apiKey`（网关也算 `apiKey`）。

### `pi.stream`（流式）
- 参数：`{ provider, id, messages, options }`
  - `messages`：A 端 provider 收到的 `TranscriptContext.messages`（工具定义已在其中的 system 消息里）。
  - `options`：只转发白名单字段：`reasoning, maxTokens, temperature, samplingParams, sessionId, cacheRetention, toolChoice, thinkingBudgets, transport, metadata, timeoutMs, maxRetries`。其余字段（`signal, fetch, apiKey, env, headers, identity, telemetry, onPayload, onResponse, onProviderStreamEvent`）不转发，B 也不接受。
- B 处理：`pi.getModel(provider, id)`，找不到回 `model_not_found`；模型属于设备 provider 时回 `model_not_found`。用 `pi.streamSimple(model, { messages }, { ...options, signal })` 跑，`signal` 是 peer RPC 的取消信号。
- 事件（经 `emit`）：
  - 每个 `AssistantMessageEvent` 去掉 `partial` 字段后发出；`start` 事件保留 `partial`（初始空回复）。
  - 流运行期间每 10 秒发一次 `{ type: "keepalive" }`。
- 结果：流结束时的最终 `AssistantMessage`（`done` 或 `error` 的消息原样）。B 端抛出的异常转成 `error` 事件加 `{ stopReason: "error", errorMessage }` 的消息，不让 RPC 本身失败（这样 A 的流总有一个正常结尾）。
- 并发：每个对端最多 8 个同时进行的 `pi.stream`，超出回 `busy`。
- 正在运行：每个 `pi.stream` 登记到 serving 表（第一步的 `serve()`）。一个对端的 serving 条目在有流运行时存在，最后一个流结束后保留 5 分钟再移除（防止标题栏闪烁）；`sessions` = 该窗口内不同 `options.sessionId` 的个数（没有 sessionId 的按 1 个算）；`models` = 用过的模型名。

## 2. A 端：每台设备一个原生 provider

### 注册
- 对每台「在线、开放、不是本机」的设备，握手后调用 `pi.models`。`piVersion` 主版本号与本机不同时不注册，记日志。
- 注册 `createProvider(...)`，经 `modelRuntime.registerNativeProvider`（PiRuntime 加一个 `setDeviceProviders` 之类的入口，同一 id 再注册即替换）：
  - id：`device:<设备 id>`；name：设备名。
  - api：`bambao-device`；baseUrl：`device://<设备 id>`。
  - auth：环境型 apiKey，`resolve` 恒返回 `{ apiKey: "device" }`，没有 login，保证立即算「已配置」。
  - models：B 的每个模型转成 `Model`：`id = "<B provider>/<B id>"`，`name` 用 B 的 name，`provider = "device:<id>"`，`api = "bambao-device"`，其余字段（reasoning、input、contextWindow、maxTokens、cost）照抄。
- 刷新时机：设备上线、开放状态变化、重新握手、presence 改名时重拉；每 10 分钟对在线设备重拉一次。
- 设备离线、未开放、被作废时：**不注销 provider**，保留最后一次的模型列表（否则打开着这个模型的会话会被 PI 悄悄换成别的模型）。请求时再报错。
- 缓存：设备模型列表写入数据目录 `device-models.json`（`{ [deviceId]: { name, piVersion, models, at } }`），启动时先按缓存注册，A 重启后会话仍能找到原来的模型。设备被作废（presence revoked）时从缓存和注册中删除。

### streamSimple
- 用 `createAssistantMessageEventStream()` 造流，立即返回。
- 设备不在线或未开放：推一个 `error` 事件结束，消息 `errorMessage` 用应用错误文案（设备离线 / 设备未开放）。
- 否则经 DeviceHub 对该设备发 `pi.stream`：
  - 不用 peer RPC 的 30 秒固定超时；改为空闲看门狗：30 秒内没有任何事件（含 keepalive）就判定失联，以 `error` 事件结束，并丢弃该对端会话（同第一步 H1b）。
  - `options.signal` 触发时发 `cancel`，以 `error`（reason `aborted`）结束。
  - A 自己维护 `partial`：从 `start` 的 partial 开始，按事件重建：`text_start/thinking_start/toolcall_start` 在 `contentIndex` 处新建块；`*_delta` 追加；`*_end` 用事件里的完整内容替换该块；工具调用参数在 delta 期间用 pi-ai 的流式 JSON 解析（若导出）更新，否则保持上一次的值直到 `toolcall_end`。每个转发给 PI 的事件都带上重建的 `partial`。
  - 最终消息：把 `provider` 改成 `device:<id>`、`model` 改成 `<B provider>/<B id>`、`api` 改成 `bambao-device`，用量和费用保留 B 算的值。
- peer RPC 错误映射成 `error` 事件：`not_open` → 设备未开放；`device_offline` 或看门狗 → 设备离线；`model_not_found` → 设备上已没有这个模型；`busy` → 设备忙；其它 → 原样信息。

### 模型列表协议（packages/protocol）
- `ModelInfo` 增加两个可选字段：`device?: { id: string; name: string; online: boolean }`、`credential?: "apiKey" | "subscription"`。设备 provider 的模型都带这两个字段。
- 设备模型变化时推 `{ type: "devices.changed" }`（沿用第一步的帧），Web 收到后同时 `refreshModels()`。
- `model.list` 照常返回设备模型（含离线设备的缓存模型，`device.online` 标出）。

## 3. 界面（apps/web，按 mockup 第 2 张图）
- 模型选择器：设备 provider 的模型按设备分组，组标题是设备名加「在线」状态点；只显示 `device.online` 为真的设备分组（离线设备的模型不列出）。每个设备模型行右侧小字「<设备名> 的 API key」或「<设备名> 的订阅登录」。搜索也匹配设备名。
- 底栏模型按钮：当前模型属于设备时，名称旁加一个小标签「<设备名>」（mockup 的样式）。当前模型的设备离线时标签照样显示（不另加状态）。
- 不改其它入口。中英文文案都加，不用 em dash。

## 4. 不做
- Agent 选择器里的设备 Claude Code（第三步）。
- 运行设置条的「在 X 上运行」标签和中断卡片（第三步，和 Claude Code 一起做）。
- 设备 id 因重新登录而变化时，旧会话里的模型引用失效，按「设备上已没有这个模型」处理。

## 5. 测试
- 核心：B 端 `pi.models` 过滤和 credential、白名单（不在白名单的字段到不了 B）、`not_open`、`busy`、keepalive、取消传到 B、异常变成 error 结尾；A 端 provider 注册/替换/离线保留/作废删除/缓存恢复、partial 重建（文本、思考、工具调用）、最终消息改写、看门狗、错误映射；两个 hub 经假中转跑一次完整的 `streamSimple`（B 用假模型流）。
- Web：分组、设备离线不显示、凭据标签、底栏标签。

## 6. 联调（本机）
本机 Center 加两个 Bambao。B 配一个指向本机假 OpenAI 兼容服务的网关（流式返回一段文字，第二轮返回一个工具调用再返回文字）。A 的 PI 会话选 B 的模型：完成一轮带工具调用的对话（工具在 A 执行）；A 的记录里 provider 是 `device:<B>`；中途中止生效（B 侧请求被取消）；B 关掉开放开关后再发消息报「设备未开放」；B 停掉后报「设备离线」；A 重启后会话的模型还是 B 的那个。
