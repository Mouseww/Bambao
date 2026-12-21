# 默认 harness 升级设计

状态：已实现（2026-12-21，未提交）。和设计稿的差异见文末"实现记录"。

目标：提高开发能力和指令遵循，减少幻觉和意图跑偏。手段是让 harness 去强制、去补信息，而不是只靠提示词劝说模型。

范围：默认 runtime PI。提示词部分（第 0 步）在所有 runtime 上生效；其余各项是 PI 扩展，Claude Code / Codex 等有自己的 harness，这次不动。

提示词文本见 `docs/harness-core-prompt-draft.md`，本文作为它的上层文档。

## 顺序总览

| 步 | 内容 | 对应编号 | 主要位置 |
|---|---|---|---|
| 0 | 提示词：`bambao` / `working_rules` 段，改 goal-focus 委派条 | 提示词草稿 + 9 的前提 | `agent/working-rules.ts`，`agent/goal-focus.ts` |
| M | 最小计数（贯穿全程） | 11 | `agent/pi/harness/metrics.ts` |
| 1 | 任务锚点：压缩后补用户原话 | 5 | `agent/pi/harness/anchor.ts` |
| 2 | todo 回注 | 7 | `agent/pi/harness/todo-context.ts` |
| 3 | 工具按场景收窄 | 8 | `agent/pi/harness/tool-groups.ts`，`pi-session.ts` |
| 4 | 探索交给 scout，配合先读后改 | 9 + 3 | `agent/pi/harness/read-guard.ts`，`subagents/src/bundled.ts` |
| 5 | 完成闸门，附带检查命令 | 2 + 1 简化版 | `agent/pi/harness/done-gate.ts`，`check-command.ts` |

每步单独提交、单独带测试，可以单独回滚。新代码放在 `packages/core/src/agent/pi/harness/`，由一个 `harnessExtension()` 汇总，在 `pi-runtime.ts:443` 的 `extensionFactories` 里紧跟 `gate.extension()` 注册。

用到的 PI 钩子（已在 `pi-coding-agent` 1.10.0 的 `extensions/types.d.ts` 核对过）：

- `tool_call`：可以拦截（`block` + `reason`）
- `tool_result`：可以替换结果内容
- `context`：每次请求前可以改要发出的消息，不落盘
- `before_agent_start`：写 section
- `agent_before_settle`：结束前追加 entry，并可 `continue: true` 让模型再跑一轮
- `session.setActiveToolsByName`：切换工具集（`pi-session.ts:180` 已经在用）

---

## 第 0 步：提示词

内容同 `docs/harness-core-prompt-draft.md` 的改动 1 到 3。另外加一处：

**改 `goal-focus.ts:10`。** 原文是 "Do it yourself by default. Delegate only when requested..."，它会压制第 4 步。改为：

```text
For exploration that spans many files or an unfamiliar area, send the scout subagent a bounded brief and work from its path:line report; read the exact spots yourself before editing. Do small, known lookups yourself. Give each agent a bounded outcome, scope, stop condition and required evidence. Parallelize independent work with disjoint writes; do not repeat delegated work.
```

这条对所有 runtime 生效；没有 scout 的 runtime 会把它当成泛指"子代理"，不影响使用。

---

## M：最小计数（11 的最小版）

**做什么：** 不做看板，只在每次 run 结束时往 `<dataDir>/harness-metrics.jsonl` 追加一行：

```json
{"at":"...","sessionId":"...","model":"provider/id","editFails":0,"readGuardBlocks":0,"gateNudges":0,"unverifiedFinish":0,"scoutCalls":0,"directReads":0,"anchorInjected":false,"enableToolsCalls":0,"userCorrection":false}
```

- `editFails`：edit/write 的 `tool_result` 返回 `isError`
- `userCorrection`：本轮用户消息匹配纠正类词（不对、不是、错了、跑偏、我说的是、wrong、not what I），只是粗略信号
- `unverifiedFinish`：闸门提醒以后，模型仍然没跑检查就结束了
- 其余各项由后面各步顺带计数

**怎么验证：** 单测，构造事件序列，断言写出的那一行。

**用途：** 每一步上线前后各跑几个历史任务，拿计数做对比。

---

## 第 1 步：任务锚点（5）

**问题：** PI 压缩时让模型把目标和约束改写成摘要（`compaction/compaction.js:386-390`），用户原话被丢掉。

**做法：** 不改压缩本身，在 `context` 钩子里补回原话。

- 当本次要发出的消息里有压缩摘要时，从 `sessionManager.getBranch()` 里找出被压缩掉的那些用户消息（位置在 `firstKeptEntryId` 之前），按原文插在摘要后面，作为一条消息：

  ```text
  The user's own messages from the part of this conversation that was summarized, verbatim, oldest first. They outrank the summary where the two differ.
  ```

- 只收真实的用户输入，不收自动化、插件注入、FreeHand 提醒这类 custom message。
- 上限：单条 2,000 字，总计约 6k token。超出时保留第一条和最近的若干条，中间写一行"省略了 N 条"。
- 内容只在下一次压缩时才变，插入位置固定在摘要后面，所以不会破坏 prompt cache。

**FreeHand 模式：** FreeHand 会取消阈值压缩（`pi-session.ts:213`），也就没有摘要，这一步在 FreeHand 下自然不触发。v1 不处理 FreeHand 自己删掉的用户消息。

**实现时核对：** 压缩摘要在 `context` 消息里的具体 role / customType 名字。

**测试：** 构造一个带 compaction entry 的 branch，断言插入的位置、内容、截断方式，以及 custom message 被排除。

---

## 第 2 步：todo 回注（7）

**问题：** todo 清单只出现在工具结果里，压缩或者隔几轮之后模型就看不到了。

**做法：** 在 `before_agent_start` 里从 branch 中找最后一次 `todo_write` 调用的 `details.todos`。如果还有没完成的项，就写入 `sections.task_list`：

```text
Your current task list (from your last todo_write). Continue from the in-progress item; update the list as items finish.
1. [x] ...
2. [>] ...
3. [ ] ...
```

- 全部完成或从没建过清单时，不写这一段。
- 直接读 branch，不改 todos 插件，两边不耦合。第 5 步也复用同一个读取函数。

**测试：** 有未完成项时写入，全部完成时不写，多次调用时取最后一次。

---

## 第 3 步：工具按场景收窄（8）

**问题：** 编码会话里挂着创作、发布、浏览器、电脑操控、设备、SSH 等七八十个工具，选错工具和顺手去做别的事都因此变多。

**做法：**

- **分组。** 按工具来源插件分组：
  - 常驻：PI 内置工具、todos、subagents、workbench、memory、skills、choice、knowledge、用户自己装的 MCP。
  - 按需：
    - `creation`：studio
    - `media`：media
    - `browser`：browser
    - `computer`：computer-use
    - `device`：pet 的 device 类
    - `ssh`：ssh
    - `automation`：flows、automations
    - `connectors`：connectors
    - `assistant`：assistant
    - `group`：groups
- **场景。** 会话的 cwd 是普通工作区（或它的 worktree）时，用"编码场景"：按需组默认不激活。助手主页、群聊、创作工作室、宠物对话维持现状，工具全开。
- **元工具 `enable_tools`。** 参数是 `group`。它的描述里列出各组名称和一句话用途；调用后用 `setActiveToolsByName` 把这一组加进来，并写一个 custom entry，会话重新加载后仍然有效。用户说"帮我生成张图"时，模型先调 `enable_tools("media")` 再用图片工具，多一步调用。
- **和 Modes 的关系。** Modes 的 `modeTools` 仍然生效，叠加在这一步之上（`permission-gate.ts:177`）。

**实现时核对：** 会话的场景从哪里拿。`pi-runtime.ts` 现在不知道会话属于哪个场景，需要 host 提供一个 `toolProfile(cwd, sessionId)`，返回 `"coding"` 或 `"full"`。助手主页是不是注册过的工作区要确认。

**测试：** 编码场景下按需组不在激活列表里；`enable_tools` 之后在；重载会话后仍然在；`full` 场景不受影响。

---

## 第 4 步：探索交给 scout，配合先读后改（9 + 3）

**前提：** 子代理失败率的问题先修稳。第 0 步已经把 goal-focus 改成鼓励探索时委派。

**4a. scout 的返回格式**（`subagents/src/bundled.ts:15-17`）。把它的提示词收紧为固定的三段：

```text
Facts: each with path:line, one line each.
Not found or unsure: what you looked for and did not confirm.
Next: the exact spots the parent should read before editing.
```

正文不超过约 400 词。

**4b. 软触发。** 同一次 run 里，主代理直接调用 read / grep / find / ls 达到 8 次，且还没有用过子代理时，在第 8 次的工具结果末尾附一行：

```text
(You have done 8 direct lookups this run. For further exploration, a scout brief keeps this context clean.)
```

每次 run 最多附一次。已经委派过，或者处在 plan 模式时不附。

**4c. 先读后改（3）。** 新建 `read-guard.ts`，挂在 `tool_call` 和 `tool_result` 上：

- `read` 成功后记录 `路径 → {mtimeMs, size}`，读一部分也算读过。edit/write 成功后也更新记录，因为自己写的内容就算已知。
- `edit` 一个没有记录的文件时拦截，提示 "Read <path> with the read tool first, then retry the edit."
- `edit` 一个记录后又变过（mtime 或 size 不同）的文件时拦截，提示 "<path> changed since you read it (by the user or another process). Read it again."
- `write` 一个已经存在但没读过的文件时拦截；新建文件放行。
- FreeHand 的上下文文件（`gate.contextFile`）豁免。
- 路径统一解析成绝对路径，Windows 下不区分大小写。
- 记录跟着会话走，压缩不清空；mtime 检查保证不会拿过期内容去改。
- 用 bash 的 `cat` 读文件不算读过：被拦后模型多一次 read 调用，这是可以接受的代价。

**测试：** 没读就改被拦；读后改放行；读后文件被外部改动再改被拦；新建文件放行；路径大小写；豁免文件。

---

## 第 5 步：完成闸门，附带检查命令（2 + 1 简化版）

**做法：** 挂在 `agent_before_settle` 上，每次 run 最多触发一次。

触发条件（满足任一条，且这次 run 不是被中止或出错结束）：

- **A.** 本次 run 有成功的 edit/write，而且最后一次修改之后没跑过检查类命令。判断方式：bash 命令匹配 `test|tsc|typecheck|lint|build|vitest|jest|pytest|cargo (check|test|build|clippy)|go (test|build|vet)|mvn|gradle`。
- **B.** 第 2 步读到的 todo 清单里还有未完成项。

触发后追加一条 custom message，并设 `continue: true`：

```text
Before you finish:
- You changed files (<list, at most 5>) and have not run a check since. Run <detected command>, or say plainly that the change is not verified and why.
- Your task list still has unfinished items: <items>. Finish them, or say which you are leaving and why.
```

只写实际命中的那一条。

**`<detected command>`** 由 `check-command.ts` 探测：从改动过的文件所在目录往上找，找到的第一个匹配即为结果。

- `package.json`：scripts 里依次找 `typecheck`、`check`、`test`、`lint`，用该目录的包管理器执行（看 lock 文件判断 pnpm / npm / yarn）。
- 否则依次看 `Cargo.toml` → `cargo check`、`go.mod` → `go vet ./...`、`pyproject.toml` → `pytest`。
- 都找不到时写 "the project's narrowest check"。

**命令由模型通过正常的 shell 工具去跑，harness 自己不执行。** 这样权限、审批和 plan 模式都照旧生效，也不用在 harness 里另外处理超时和输出截断。

**这是相对上一轮讨论的一处调整。** 原先说 1 的简化版是"闸门触发时由 harness 跑一次 tsc"。改成由模型去跑，是因为 harness 直接执行项目脚本会绕过权限设置。每次编辑后立即用 language server 出诊断（完整的 1）留到第二期。

**不触发的情况：** plan 模式；无人值守 run 没有 shell 权限时，只提 todo，不要求跑检查；用户在这轮里明确说了不用测试时（v1 不做语义判断，误触发的代价只是多一轮回复，可以接受）。

**测试：** 改了没测时触发；改了也测了不触发；只读不触发；todo 未完成时触发；每次 run 只触发一次；中止不触发；检查命令探测覆盖 pnpm monorepo（本仓库根目录应得到 `pnpm typecheck`）。

---

## 不在这次范围

- 结论核对（4）、死循环检测（6）、按模型选编辑格式（10）
- 编辑后即时诊断（完整的 1）
- Claude Code / Codex 等其他 runtime 的机制层改动
- 任何界面改动。这次没有界面；如果以后要在设置里加开关或显示计数，先出 mockup。

## 风险

| 风险 | 缓解 |
|---|---|
| 先读后改让习惯用 `cat` 的模型多绕一步 | 拦截信息写明该用 read；计数里看 `readGuardBlocks`，过高再调整 |
| 闸门误触发，多一轮回复 | 每次 run 只触发一次；计数里看 `gateNudges` 和 `unverifiedFinish` |
| 工具收窄后，模型不知道还有被收起来的工具 | `enable_tools` 的描述里列出所有组；用户点名的能力模型能找到 |
| 锚点插入的原话太长 | 设上限并截断；只在压缩后出现 |
| scout 不稳定会把委派变成负担 | 第 4 步排在子代理失败问题修好之后；软触发只是提醒，不强制 |

## 实现记录（2026-12-21）

代码在 `packages/core/src/agent/pi/harness/`：`extension.ts`（Harness，汇总所有钩子）、`anchor.ts`、`todo-context.ts`、`read-guard.ts`、`run-state.ts`（查找提醒和闸门判断）、`check-command.ts`、`metrics.ts`、`tool-groups.ts`、`branch.ts`。

和设计稿的差异：

1. **第 3 步没有新写 `enable_tools`。** PI 1.10 自带工具延迟机制：工具设 `exposure: "deferred"` 和 `namespace` 后不会声明给模型，内置的 `tool_search` 能搜到并激活。编码场景下，`plugin-host.dynamicExtension({ deferTools: true })` 把 `DEFERRED_PLUGINS` 里插件的工具改成 deferred，harness 在 `session_start` 时把 `tool_search` 加进激活列表。场景由 host 的 `plugins.toolScene(cwd)` 判断：注册过的工作区（含其 worktree），有 `.git` / `package.json` 等项目标记，且没有 `works/` 目录。
2. **`bambao` 和 `docs` 两段由 harness 在 `before_agent_start` 里直接写。** plugin-host 会把 PI 内置段名（含 `docs`）从插件或 host 提供的 section 里过滤掉（`RESERVED_SECTION_NAMES`），走 context provider 覆盖不了。`working_rules` 仍是 host provider，所有 runtime 都生效。
3. **注册顺序：** harness 在 `gate.extension()` 之前，先读后改的拦截发生在请求用户审批之前。
4. **run 状态在 `agent_settled` 时重置**，不在 `agent_start` 时重置：闸门续跑属于同一个 run，这样保证闸门每次 run 只触发一次。
5. **计数文件：** `<dataDir>/runtimes/pi/harness-metrics.jsonl`。

测试：

- `packages/core/test/harness.test.ts`：23 个单测。
- `packages/core/test/harness-pi.test.ts`：真实 PI 会话，不调用模型，经 PI 的 runner 触发钩子。覆盖工具延迟和 tool_search 激活、提示词分段渲染、压缩后锚点注入、先读后改，以及闸门只触发一次。

未在真实模型上跑过，计数文件里的数据要在实际使用后才有。

## 补充：子代理对所有 runtime 开放（2026-12-21）

起因：Claude Code runtime 里模型永远调不到子代理。原因有二：`peer.ts:36` 把 Claude Code 自己的 `Task`/`Agent` 一直放在 `disallowedTools` 里；Bambao 自己的 `subagent` 工具只作为 PI 扩展注册，没有走 tool bus。

原则：Bambao 是工作台，runtime 可以随时换，子代理（定义、限额、侧边栏、`scout` 等）属于工作台，不属于某个 runtime。所以不放开 Claude Code 自带的 Task，而是把 Bambao 的 `subagent` 工具经 tool bus 给所有 runtime。

- `SubagentRuntime.toolSpec()`：PI 扩展和 bus 工具共用同一份描述和参数。`busTool(deliver)` 返回 bus 用的工具，`deliver` 负责把"后台子代理已完成"送回对话。
- `agent/bus/subagent-tool.ts`：`subagentBusTool()`，Claude Code / Codex / opencode / ACP 四个会话的 `externalTools()` 都追加它。后台完成的消息用该会话的 `prompt(..., "followUp")` 排队送回（PI 用 `pi.sendMessage`，其他 runtime 没有这个通道）。聊天的文件在另一台设备时（peer）不提供，否则子代理会在错误的磁盘上工作。
- 侧边栏的 `subagents_update` 事件本来就由 host 发出，与 runtime 无关。

已知限制：
- 后台完成的通知在非 PI runtime 里显示为一条用户消息，不是 PI 那样的卡片。
- 非 PI runtime 的会话重启后，已完成子代理的记录不会从对话记录里恢复（`restore()` 读的是 PI 的消息）。
- 未在真实的 Claude Code 会话里跑过；只有单测和既有的 host 测试。
