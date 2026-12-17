# 直接使用自己其他设备的模型和 Claude Code

状态：设计已定（2026-12-17 逐项确认），未实现。下一步是界面 mockup，确认后再写代码。

## 目标

A 设备的会话里，像选本机选项一样直接选 B 设备的 PI 模型和 B 的 Claude Code 来发消息。会话、记录、文件、审批全部在 A；B 只出登录和算力。不经过「共享给我的」，不依赖 frp。

背景：部分机器开不了 frp（杀毒软件拦截 frpc），而 v0.48 的远程 Agent（docs/cross-device-models.md）需要共享令牌，跨网络时还要 B 访问 A 的隧道地址。

## 决定

### 信任
- 同一个 Center 账号下的设备自动互信，不需要配对或令牌。
- 设备身份用现有的每设备 Ed25519 密钥（packages/core/src/center-device-key.ts，登录时注册到 Center 的 `device_sessions`）。
- 用户能在 Center 后台和客户端看到自己的设备，后台移出设备即作废它的公钥。

### 与 v0.48 的关系
- 自己的设备只走新方案；如果自己的设备也在「共享给我的」里，按账号设备显示，共享入口隐藏，不出现两次。
- 别人的设备（共享给我的）维持 v0.48 原样，不迁移。

### B 侧控制
- B 的设置里一个总开关「允许我的其他设备使用本机的模型和 Agent」，默认开启。关闭后 B 在 A 的列表里显示为「未开放」。
- 不做逐模型白名单：B 上 PI 可用模型全部开放，Claude Code 整体开放。
- B 正在为其他设备执行时，状态栏有标识，可查看来源设备和会话数，可一键断开。

### 通道
- Bambao server 进程内常驻一条出站 WSS（443）连到 Center，不起任何外部可执行文件，不监听任何端口。
- 第一期只走 Center 中转；局域网直连放第二期，作为传输层优化，协议不变。
- 中转在 Center 的 `api` 进程里：新增 `/api/v1/devices/link`，access token 加设备私钥签名握手；连接表在内存，按账号到设备路由（当前单实例，多实例以后再加 Redis 或粘性路由）。
- 设备列表复用 `device_sessions`，补 `name`、`last_seen`；在线状态由 WS 连接决定。Caddy 不用改。
- 流量第一期不收费，单账号设宽松速率上限防滥用。
- frp 不动，继续负责网页和手机访问。

### 端到端加密
- 每次连接：双方生成一次性 X25519 密钥，用 Ed25519 设备私钥签名后经 Center 交换，用 Center 下发的对方公钥验签，HKDF 派生会话密钥。
- 每帧 AES-256-GCM，带递增序号防重放。只用 Node 自带 crypto。
- Center 只看到账号、设备对和字节数。
- 不防作恶的 Center 换公钥（中间人）；第一期不做指纹核对，设备列表展示公钥指纹，留作以后。

### PI 模型
- 在 PI 的 `streamSimple` 层转发，不在 HTTP 层。
- A 为每台在线设备注册一个原生 provider（`device:<id>`，方式同 packages/core/src/agent/pi/gemini-cli/provider.ts），模型列表是 B 上 PI 可用的全部模型。
- A 把 model id、context（系统提示词、消息、工具定义）和选项序列化发给 B；B 调自己的 `pi.streamSimple`，把 `AssistantMessageEvent` 流原样传回；A 中止时 B 跟着 abort。
- B 上所有凭据都能用（API key、网关、PI OAuth、Gemini CLI、Antigravity），刷新由 B 负责，凭据不离开 B。
- 握手交换 PI 版本，主版本不一致显示「版本不兼容」。

### Claude Code：B 无状态执行
- A 保存会话的 Claude Code 记录（jsonl）作为唯一正本。
- 每一轮：A 把记录和新消息发给 B；B 写入临时目录，用 Agent SDK `resume` 跑这一轮；结束后回传新增记录行和事件流，删除临时记录。
- B 上关掉 Claude Code 全部内置工具（Read、Write、Edit、Bash、Glob、Grep、WebFetch、Task 等），`settingSources: []`，不加载 B 本机的 CLAUDE.md、skills、MCP，也不加载 B 上 Bambao 的插件工具。
- 工具：B 用 Agent SDK 进程内 MCP（`createSdkMcpServer`）注册 `bambao` 服务器，每次调用经通道交给 A 上这个会话的 ToolBus 执行（复用 apps/server/src/peer-access.ts 的 peer ToolBus，换掉 HTTP 传输和令牌）。工具集合等于 A 这个会话本来能用的全部：文件、命令、搜索、A 在 Bambao 里配置的 MCP 和 skills。
- 审批全部走 A 的权限门，在 A 的界面弹出；B 上 Claude Code 用 `bypassPermissions`，因为它只剩桥接工具。
- A 工作区的 CLAUDE.md 由 A 读出，作为追加系统提示词传给 B。
- 不拆出 Claude 订阅授权当普通 API 用（封号风险）。
- Codex 下一期，用同样思路（`codex exec resume` 加 rollout 文件）。

### 失败处理
- 只在一轮结束时提交：收到 B 的「本轮完成」加记录增量后才写入 A 的正本。中途断开时正本停在上一轮，界面把这一轮标成「已中断」，已显示的文字保留。
- 一轮中 30 秒无事件也无工具调用即判定失联；工具在 A 执行的时间不计入。
- 不自动重试（工具可能已有副作用），只给「重试这一轮」按钮。
- 记录在 A，所以 B 不可用时可以把会话切到另一台设备的 Claude Code 或 A 本机的 Claude Code 继续。
- 错误文案分开：设备离线、设备未开放、Claude 未登录或已过期、Claude Code 版本不兼容、额度用尽（转达原报错）。

## 界面（先出 mockup）

在真实 Bambao 界面上重建，以 docs/mockups/remote-agent.html 为起点：

1. Agent 选择器：本机 PI、Claude Code 下面按设备分组（「台式机 · Claude Code」），离线或未开放置灰并给原因。
2. 模型选择器：选 PI 时多出按设备分组的模型；选设备的 Claude Code 时列 B 上 Claude Code 可用模型。
3. 会话里：输入框上方运行设置条里的小标签「在 台式机 上运行」加连接状态（中转中 / 离线）。
4. 设置 → 我的设备：本账号设备（名称、在线、公钥指纹）、本机开放开关、正在为哪些设备运行。
5. B 的状态栏标识：正在被其他设备使用时显示。

「共享给我的」不变。

## 分步交付和验收

每一步都在两台真机上验收（其中一台是开不了 frp 的机器），不只看单元测试和类型检查。

1. 通道（Center 加客户端）：设备列表和在线状态、中转、加密握手、开放开关、我的设备页面。
   验收：两台真机互见在线，加密 ping 来回通；Center 日志和数据库里只有字节数，没有明文。
2. PI 模型：每设备原生 provider、`streamSimple` 转发、版本检查。
   验收：A 的 PI 会话里用 B 的 API key 模型和 B 的 OAuth 订阅模型各完成一次带工具调用的对话；中止生效；B 掉线报错正确。
3. Claude Code 无状态执行：记录正本在 A、工具桥接、失败处理、切换设备续聊。
   验收：A 里用 B 的 Claude Code 完成一个改文件加跑命令的任务，审批在 A 弹出；结束后 B 的临时目录已清空；会话切到 A 本机 Claude Code 继续，历史完整。

旧版本 Bambao 不连这个通道，自然不出现在列表里。

## 以后

局域网直连、指纹核对、多实例中转、Codex、v0.48 的 peer-mcp 改走通道、网页访问迁出 frp。
