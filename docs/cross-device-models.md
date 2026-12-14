# 跨设备使用 Agent 和模型

目标：A 设备添加了 B 设备的 Bambao（共享给我的）之后，在 A 里不切换到 B，就能用 B 的 Agent runtime 和模型新建会话。模型范围是 B 上该 runtime 能用的全部：runtime 自己的登录，加上 B 设置的网关。Bambao 自己的模型不参与共享。

## 做法

不新增连接和协议。A 已经为每个共享保持一条到 B 的连接（apps/web/src/lib/remotes.ts），会话按 sessionId 路由到 B，事件经 A 的主连接回来。缺的只是新建会话时能选 B 的 Agent 和模型：

1. 连接成功后，A 向 B 读 runtime.list，记在 RemoteShare.runtimes（旧版本 B 没有这个方法，就不提供选择）。
2. 选了某个 Agent 后，按需向 B 读模型：PI 用 model.list，其他用 runtime.models（含自登录和网关）。这三个方法本来就在访客的全局只读白名单里（SHARE_GLOBAL_READS），B 侧权限不用改。
3. startSharedChat(id, cwd, { runtime, model }) 把 runtime / agent / model 带进 session.create，会话在 B 上运行，用 B 的 runtime、凭据和网关。凭据不离开 B。
4. B 的 session.create 补了一处：PI 会话原来忽略传入的 model，现在传了就用它，否则仍用设置里的新会话默认模型。

## 界面

共享工作区那一行的「+」左边多一个小箭头：展开后先选 Agent，再选模型（或「默认模型」），选定即在 B 上新建会话。「+」仍然按 B 的默认开始。这个入口是为了少改动先做的，位置和文案待确认。

## 边界

- 授权不变：仍需 B 给的共享凭据，范围是工作区，级别至少「对话」。会话权限上限由 B 的授权决定。
- 新会话必须落在 B 的某个共享工作区里（A 的目录在 B 上不存在）。
- 已开的共享会话里，model.set 和 session.switchRuntime 本来就走 B（需「操作」级别），不变。

## 在 A 的会话里使用 B 的 Agent 和模型（已实现）

A 的普通会话里，Agent 选择器列出已添加设备（「共享给我的」里的设备）的 Claude Code 和 Codex，选了之后模型选择器显示 B 的模型（B 的 runtime 登录加 B 的网关）。会话、记录、工作区、审批都在 A；B 只出模型。mockup 见 docs/mockups/remote-agent.html。

### 流程
1. A 的网页客户端把已添加的设备（地址加共享令牌）同步给 A 的服务器（`device.sync`，只有本人能调，存在 devices.json，客户端永远看不到令牌）。
2. `runtime.list` 给每个设备追加它的 Agent，id 形如 `dev:<设备>:<agent>`，带 `device` 信息；连不上的设备显示为离线。`runtime.models` 对这类 Agent 直接问 B。
3. 在 A 新建会话选了设备的 Agent：A 的服务器用自己的 WebSocket 连到 B（core/agent/remote/link.ts），在 B 上新建一个会话并订阅它的事件，同时为这个会话在 A 本机开一个 MCP 授权（`/peer-mcp`，一会话一令牌一文件夹）。
4. B 的 Claude Code 禁用自带的文件和命令工具，改用这个 MCP 操作 A 的文件夹；Codex 沙箱只读并被要求只用 peer 工具。B 的 Agent 用 B 的登录请求模型。
5. 每次 MCP 调用先过 A 这个会话自己的权限门（`peerGuard`），审批在 A 弹出；B 侧对 peer 工具不再重复审批。
6. 消息、中止、模型切换转发到 B；B 的事件原样转给 A 的界面（B 的权限模式事件被过滤，界面显示的永远是 A 的）。
7. A 重启后重开会话：令牌保存在 peer-grants.json，会话重开时按同一令牌恢复授权，B 上还在运行的会话继续可用。删除会话时 B 上的会话和授权一并结束。

### 地址
B 要能访问到 A 的 MCP 地址：B 在同一局域网时用 A 同网段的局域网地址直连（不需要公网，需要 A 开启局域网访问）；B 与 A 在同一台机器时用本地端口；B 在别的网络才用公网隧道或域名（apps/server/src/peer-address.ts）。都不满足时报错并提示开启哪一项。局域网内是 http 明文，令牌只对这一个会话和文件夹有效。

### 对 B 的要求
- B 给 A 的共享必须是「工作区」范围、级别至少「对话」（A 用它在 B 上新建会话；会话归在这个工作区名下，但文件不在 B）。
- 「操作」级别才能在 B 上改模型和思考级别、回答 B 的提问；低于这个级别时，改思考级别静默忽略，其它提问自动取消。

### 已知限制
- Codex 是软约束（只读沙箱加指令），Windows 上沙箱的实际效果要真机验证；Claude Code 是硬禁用。
- B 上 Bambao 自己的插件工具（记忆、工作台文件等）仍在，作用在 B 上。
- 共享访客不能在 B 上删除会话，所以 A 删除会话后 B 上会留下一个已失效的会话（它的 MCP 令牌已作废，不能再动 A 的文件）。
- 从已有会话切换到设备的 Agent（switchRuntime）不会带上之前的对话内容。
- 压缩、回溯、分叉、删除消息在这类会话里不可用（B 的历史由 B 管）。
- 没有用两台真机端到端验证；已验证的是各层的单元测试和类型检查。
