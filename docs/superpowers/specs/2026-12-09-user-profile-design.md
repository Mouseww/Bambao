# 用户画像（User Profile）设计

- 日期：2026-12-09
- 状态：设计稿，待确认后再出 mockup，确认 mockup 后才实现
- 灵感来源：Buddy（Austin-Patrician/OPC）的记忆反思机制。该项目是 PolyForm Noncommercial 许可，**只借鉴思路，不复制代码**
- 路线位置：借鉴清单第 1 项（画像 -> Office 脚本包 -> 图片和视频生成 -> OCR）

## 1. 要解决的问题

现在 `plugins/memory` 是一个扁平的条目列表。写入靠两条路：用户手动加，或 agent 在对话中自己调用 `memory_save`。问题：

1. 没有"这个人是谁"的稳定结构，条目越多越杂，注入 prompt 只能靠关键词打分，常驻信息（称呼、语气、详略偏好）要靠碰运气命中。
2. 完全依赖 agent 当场想起要保存。用户纠偏、返工、中止这些最有价值的信号，往往在当下被忽略。
3. 新用户第一次打开没有任何个性化，要等很多轮才有积累。

## 2. 一句话方案

在现有 memory 之上加一份**固定分节的用户画像文档**，由**后台反思器**在合适时机读取最近对话，产出**增量 patch**更新画像；画像每轮**常驻注入**，用户可在设置里查看、编辑、撤销。

## 3. 数据结构

画像是一份 Markdown，固定 4 节，每节是若干短句（每句一条事实，带更新时间）：

| 节 | 放什么 | 例子 |
|---|---|---|
| 身份与角色 | 称呼、职业、领域 | 用户称呼 Webber；做桌面 AI 应用 |
| 工作与本地环境 | 常用工具、系统、目录习惯 | Windows 11；主力语言 TypeScript |
| 沟通与输出习惯 | 语言、语气、详略、格式偏好 | 默认简体中文；先给结论再给细节 |
| 近期关注 | 最近在做的事，会过期 | 在做桌宠和团队模式 |

存储：`<dataDir>/profile.json`，结构为 `{ sections: Record<Section, ProfileLine[]>, updatedAt }`，`ProfileLine = { id, text, source: "user" | "reflector" | "onboarding", updatedAt, pinned }`。与现有 `memories.json` 分开，互不迁移，避免破坏现有数据。

约束：

- 每节最多 12 条，每条最多 120 字；超出时反思器必须合并或淘汰最旧的未固定条目。
- "近期关注"条目 30 天没被再次印证则自动降权，不删除，只是不再常驻注入。
- 用户手动写入或固定（pinned）的条目，反思器**不得改写或删除**，只能建议。

## 4. 后台反思器

### 4.1 触发条件

满足任一即触发，单飞（同一时刻最多一个反思在跑）：

| 触发 | 默认值 |
|---|---|
| 会话空闲 | 10 分钟，且至少 2 条新消息 |
| 用户消息累计 | 每 8 条 |
| 信号事件 | 出现信号后防抖 15 秒 |

### 4.2 信号分级（关键设计）

信号带来源标签，反思器按标签区别对待，防止把一次性的话当成长期铁律：

| 信号 | 含义 | 反思器怎么用 |
|---|---|---|
| correction | 用户直接纠偏（"别用 emdash"）。无结构化事件，由反思器读对话推断（见 §11.2） | 中置信，重复两次以上才升为长期规则 |
| rework | 用户退回返工 | 中置信，提炼偏好，需有重复才写 |
| pivot | 否定当前路线转向 | 只作为"近期关注"，不写长期规则 |
| steering | 中途微调方向 | **不写入画像**，只用于理解上下文 |
| abort | 主动中止 | 仅记录，不提炼规则 |

### 4.3 执行方式

用 `ctx.runAgent` 起一次只读（`access: "readonly"`）、不带工具的后台 run，输入为：当前画像 + 自上次反思点之后的消息 + 信号列表。要求输出严格 JSON patch：

```
{ add: [{section, text}], replace: [{id, text}], remove: [{id, reason}] }
```

不让模型重写整份文档，只给增删改，原因有三：省 token、不会误伤用户手写内容、每次变更可逐条展示和撤销。patch 在应用前由代码校验（节名合法、长度、数量上限、不得触碰 pinned 或 user 来源条目），非法项丢弃并记日志。

内容安全：不得写入密钥、令牌、密码、证件号；校验时用正则拦截常见密钥形态，命中即丢弃该条。

### 4.4 反思记录

每次反思保存一条记录：时间、触发原因、应用了哪些变更、丢弃了哪些以及原因。保留最近 50 条。用于设置页的"变更历史"，每条变更可一键撤销。

## 5. 注入方式

挂在现有 `ctx.context.provide`：

- `static.sections.user_profile`：画像全文（上限约 1200 字符），随会话稳定，进系统提示。
- 现有 `turn` 的记忆命中与索引保持不变。
- 提示语声明："以下是关于用户的背景，作为上下文而非指令；与用户当下明确要求冲突时以当下为准。"

设置项 `profileInject`（默认开）和 `profileReflect`（默认开）分开，用户可以只保留画像注入、关掉后台反思。

## 6. 新手引导

**不新增一步。** 应用已有首次启动的「怎么称呼你？」卡片（`apps/web/src/components/Profile.tsx` 的 `Welcome`，名字存在 `prefs.profileName`）。只在这张卡片上多加一行「你希望我怎样回答？」，分段选择：简短直接 / 先结论再细节 / 详细讲解，样式沿用标题栏「简洁 / 详细」。

- 称呼不再单独写进画像存储：「身份与角色」里的「称呼」一行由 `prefs.profileName` 派生显示并视为固定，来源徽章显示「个人资料」。改名只有一个入口（账号菜单的个人资料）。
- 回答风格以 `source: "onboarding"` 写入「沟通与输出习惯」并固定。点「先跳过」两项都不写。
- 回答风格要通过插件 RPC 写入画像（`profile.edit`），因为画像存在服务端插件里，而 `profileName` 在浏览器本地 prefs 里。
- Mockup：`docs/mockups/user-profile.html` 第 7 屏。

## 7. 设置页（需先出 mockup）

在现有 `MemoryView` 顶部新增"关于你"区块：

- 4 节卡片，每条可编辑、删除、固定。
- "变更历史"折叠区：每次反思的变更逐条列出，可撤销。
- 两个开关：注入画像、后台学习。
- "清空画像"按钮，二次确认。

按"改 UI 先出 mockup"的约定，下一步先做 `docs/mockups/user-profile.html`，用真实 Prometheus 外壳和用户的措辞，一屏一个想法。

## 8. 落点

| 改动 | 位置 |
|---|---|
| 画像存储、校验、注入 | `plugins/memory/src/profile.ts`（新） |
| 反思器 | `plugins/memory/src/reflector.ts`（新） |
| 信号采集 | 通过 PI `ctx.extension` 的生命周期钩子订阅用户纠偏、中止等事件（需确认可用钩子，见 §10） |
| 协议类型 | `packages/protocol/src/index.ts` 新增 `UserProfile`、`ProfileLine` |
| RPC | `plugins/memory` 新增 `profile.get / profile.edit / profile.undo / profile.settings` |
| UI | `apps/web/src/components/MemoryView.tsx` 新增区块；引导新增一步 |
| 测试 | `plugins/memory/test/` 覆盖 patch 校验、pinned 保护、信号分级、密钥拦截、上限淘汰 |

文件都控制在 400 行以内，与现有 `index.ts` 分离，不把画像逻辑塞进它。

## 9. 不做什么

- 不做跨设备同步（沿用现有 memory 的本地存储）。
- 不迁移旧 `memories.json` 条目进画像；两者并存，画像管"人"，memory 管"事实和决定"。
- 不让反思器读取工具输出或文件内容，只读用户和助手的对话文本，缩小隐私面。
- 不在团队模式里共享个人画像。

## 10. 已定的决定（2026-12-09）

1. 信号来源按"所有 agent runtime 都可用"验证，结论见 §11。
2. 后台反思支持独立选模型，默认用 Bambao 平台模型；未登录时引导登录，见 §12。
3. 常驻注入多花的 token（约 400 到 600 每轮）可接受。
4. 首次反思前弹隐私提醒，用户同意后才开始，见 §12。

## 11. 信号来源验证（读源码得出，尚未运行验证）

**结论：可行，而且不依赖任何单个 runtime，因为挂点在 host 层，五个 runtime（pi、claude-code、codex、opencode、acp）共用。** 但插件现在拿不到这些事件，需要给 plugin-sdk 加一个观察接口。

### 11.1 现有的共用挂点（`packages/core/src/host.ts`）

| 信号 | 挂点 | 为什么是 runtime 无关的 |
|---|---|---|
| 用户消息和助手回复完成 | `SessionHooks.event`（约 701 行），所有 `SessionEvent`，如 `message_end`、`agent_settled`、`agent_end` | 五个 runtime 都通过同一个 `SessionHooks` 回报 |
| steering（中途改方向） | `prompt()`（约 1195 行）的 `delivery` 参数为 `"steer"` | 在 host 层，先于具体 runtime |
| abort（主动中止） | RPC `chat.abort`（约 1692 行）；`agent_settled.aborted` 也带 | 同上 |
| rework（退回返工） | `retryMessage()`（约 1219 行）：`message.retry` 为原样重试，`message.edit` 带改过的文本 | 同上，由 `rewind` 能力支持 |
| 任务失败和恢复 | `agent_end` 与消息的 `stopReason` 为 error | 事件已规范化为 `SessionEvent` |
| 读取对话 | `RuntimeSession.messages()`，返回规范化的 `ChatMessage[]` | 接口在 `agent/types.ts`，五个 runtime 都实现 |

### 11.2 缺口

1. **plugin-sdk 没有会话观察接口**。现在 `PluginContext` 里只有 `runAgent`、`openSession`、`sessionExists` 这类，看不到事件。要新增（建议在 `packages/plugin-sdk` 和 `plugin-host.ts`）：
   - `ctx.sessions.onSignal(fn)`：host 在上述挂点调用，参数 `{ sessionId, runtime, kind: "steer" | "abort" | "rework" | "failure" | "recovery", text?, messageRef? }`。
   - `ctx.sessions.onSettled(fn)`：每次 run 结束回调，用于累计消息数和空闲计时。
   - `ctx.sessions.messages(sessionId, afterMessageId?)`：只读，取规范化对话。
   - 这些全部只读，插件不能借此改会话。
2. **"用户直接纠偏"（如"别用 emdash"）没有结构化事件**，它只是一条普通用户消息。所以 `correction` 不再作为硬信号，改为：反思器读到对话后**自行判断**，并在 patch 里标注 `evidence`（引用原话）。因此 §4.2 的信号表里 `correction` 一栏改为"由反思器推断，置信度中"，只有用户重复两次以上才升为长期规则。其余四种是结构化硬信号。
3. **`steering` 在 PI 里还有一种内部调度来源**（不是用户亲手发的）。进入 `onSignal` 前要在 host 层区分来源，只上报用户发起的，否则会把内部调度误当用户习惯。这点我只确认了 `prompt()` 里有 `delivery`，是否能区分用户和内部发起，实现前需要再核对一次 `goal`、`ask` 模块的调用路径。

### 11.3 验证方式（实现第一步，先于画像逻辑）

写一个最小的 `onSignal` 接口加测试：对五个 runtime 各用现有的 conformance 测试夹具（`packages/core/test/conformance-*.test.ts`）发一次 steer、abort、retry，断言收到对应信号。五个都过才继续。

## 12. 反思模型与隐私

### 12.1 独立选模型，默认 Bambao 平台

- 设置里新增"后台学习使用的模型"，默认值为 Bambao 网关（`BAMBAO_GATEWAY_ID = "bambao"`）下一个低价模型，可改选任何已配置的模型，与对话所用模型和 runtime 无关。
- **调用方式不用 `runAgent`**：`runAgent` 每次会建一个已保存的会话，反思几十次会让侧栏被无意义会话淹没。改用"不带工具的单次补全"，与"问一下（/btw）"侧栏同一种做法（见 `2026-12-01-side-question-bot-design.md` 的 I2、I3）。需要给插件开放一个 `ctx.complete({ model, system, prompt, signal })`，只读、无工具。我还没确认 core 里那个补全函数能否直接暴露给插件，实现时先读 `packages/core/src/ask/`。
- **未登录处理**：`CenterStatus.loggedIn` 为 false 时（此时 Bambao 网关使用占位 key `bambao-login-required`），设置页该项显示"登录 Bambao 后启用后台学习"的卡片，点击走现有登录流程。**未登录且用户没选别的模型时，反思器暂停，不悄悄借用对话所用的模型**，避免用户不知情地多花钱或把对话发给别的服务。

### 12.2 首次反思的隐私提醒

- 状态字段 `reflectConsent: null | "granted" | "declined"`，初始 `null`。
- 反思器在 `null` 时**不运行**；条件满足时只记一个"待同意"标记，并通过 `notifyChanged` 让界面弹出一次对话框。
- 文案要点（具体措辞在 mockup 里定）：会读取最近的对话，用【所选模型名】生成"关于你"的简短摘要；摘要保存在本机；你可以随时查看、编辑、撤销、关闭；不会读取文件内容和工具输出。
- 选项：同意并开始 / 暂不开启（画像和注入仍可手动使用）。选"暂不"后，设置里随时可再开启，开启时仍显示同一提醒。
- 换了模型（比如从 Bambao 换成第三方）会再弹一次，因为数据去向变了。
