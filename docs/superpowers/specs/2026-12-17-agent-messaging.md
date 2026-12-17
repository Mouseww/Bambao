# Agent 之间的通信：问一下 ⇄ 主对话 ⇄ 子代理

日期：2026-12-17 · 状态：已实现（首版）

## 1. 要解决的问题

1. 「问一下」是一次不带工具的模型调用：它只能回答，不能做事，发现问题后用户得自己复制到输入框。
2. 主对话 Agent 派出子代理后只能 `status` / `wait` / `stop`：`status` 看不到进度（只有状态和最终输出），也没法把新信息告诉正在跑的子代理。

## 2. 模型

每个对话里有三类可被寻址的 Agent：

| 地址 | 是谁 | 能收到什么 |
| --- | --- | --- |
| `main` | 主对话 Agent | 一条用户消息（运行中则插入当前回合，空闲则开新回合） |
| `ask` | 「问一下」Agent（独立的小 Agent，自己的线程和工具，不进主对话上下文，不排主对话的队） | 用户的提问 |
| `subagent:<runId>` | 子代理（仅 PI 运行的子代理可收消息） | 运行中的插入消息 |

三条通道，权限不同：

```
 问一下 ──(提议 → 用户同意)──▶ 主对话
 问一下 ──(提议 → 用户同意)──▶ 子代理
 主对话 ──(subagent 工具: status / ask / send)──▶ 子代理
```

规则：**不是用户写的、会让有写权限的 Agent 行动的消息，必须经用户同意才能发出。**
- 问一下 → 主对话 / 子代理：模型只能“提议”（`send_to_main`、`send_to_subagent`），消息进入面板里的待确认卡片，用户可以改字、发送或不发。模型自己发不出去。
- 主对话 → 子代理：子代理本来就是主对话派出的，不需要再批准。

## 3. 问一下作为独立 Agent

`AskService` 原来是一次 `stream` 调用。现在在同一个服务里跑一个有上限的工具循环（最多 6 轮模型调用）：

- 工具（全部只读，除提议外不产生副作用）：
  - `subagent_status`：列出本对话子代理的状态与进度摘要；带 `id` 时给最近的步骤。
  - `send_to_main(text)`：提议给主对话发一条消息。
  - `send_to_subagent(id, text)`：提议给某个运行中的子代理发一条消息。
- 没有文件、命令等其他工具；对话内容仍以快照放进提示里。
- 未注入工具（`deps.tools` 缺省）时退回单次调用，行为与旧版一致。
- 每轮的工具调用记在 `turn.actions`，面板里显示成一行“查看了子代理进度”这类小字。
- 同一线程里最多 5 条待确认提议，超过后工具返回错误，让模型先请用户处理已有的。

### 提议（AskProposal）

```ts
interface AskProposal {
  id: string; turnId: string; at: number;
  to: { kind: "main" } | { kind: "subagent"; id: string; agent?: string };
  text: string;
  status: "pending" | "sent" | "rejected" | "failed";
  error?: string;
}
```

RPC：`ask.proposal { sessionId, proposalId, action: "approve" | "reject", text? }`。同意时可带改过的 `text`。`failed` 的提议可以再次同意（重试）。

投递（`host.deliverFromAsk`）：
- 主对话：运行中用 steer 插入，否则作为新回合发送。消息正文前加 `（来自「问一下」，经你同意转达）`，聊天记录里能看出来源，主对话也知道来源。
- 子代理：`SubagentRuntime.tell`，运行中的 PI 子代理在下一个步骤边界收到；已结束或不是 PI 的直接失败，卡片显示原因。

## 3b. 前置能力：并行回答，不打断正在做的事

通信的前提是：一个 Agent 正在忙（主对话在跑工具、子代理在执行），别的 Agent 问它话，它也能答，而且它自己的运行一步都不能被打断。

做法：**回答不由运行中的那个 Agent 来写，而是起一份“并行副本”**。副本拿到目标当前的记录快照（主对话：对话消息；子代理：任务和步骤），用一次不带工具的模型调用，以第一人称回答。

对被问的一方保证：
- 不调用 `prompt` / `steer` / `followUp` / `abort`，不进它的队列，不占子代理的并行名额，不等它的回合结束。回答只读快照，所以即使它正卡在一个很长的工具调用里也能答。
- 副本没有工具，不能行动，也不承诺行动。系统提示里带一个 `<status>`，告诉副本真身是在忙还是空闲，并提醒“快照之后发生的事你看不到”。
- 真身看不到这次问答；要让它知道或去做，必须另外发消息（第 3 节的提议，或主对话的 `send`）。
- 同一对话同时最多 3 个并行回答，超过直接返回错误；每个回答 60 秒超时；提问方放弃（中止信号）就停。

谁能问谁：

| 提问方 | 被问方 | 入口 |
| --- | --- | --- |
| 问一下 | 主对话 | 工具 `ask_main` |
| 问一下 | 子代理 | 工具 `ask_subagent` |
| 主对话 | 子代理 | `subagent` 工具 `ask` |
| 子代理（PI） | 主对话 | 子代理的工具 `ask_parent`（仅当宿主能回答时才提供，随这个子代理的停止而取消） |

实现：`packages/core/src/ask/parallel-reply.ts`（`replyAsMain`）、`SubagentRuntime.ask`、`host.replyForMain`。

## 4. 主对话 → 子代理

`subagent` 工具新增/增强：

- `status {id}`：除状态外给进度摘要：已运行时长、工具调用数、tokens、正在用的工具、最近几步、最后一段文字。
- `ask {id, question}`：子代理的并行副本基于任务和执行记录回答（见 3b）。不打扰子代理，所有运行器（PI / Claude Code / Codex）都能用。没有可用模型时返回说明。
- `send {id, message}`：把消息插入运行中的 PI 子代理，在它步骤里记为一条“来自主对话”的消息（面板可见）。Claude Code / Codex 子代理不支持，明确返回原因。

运行器通过 `RunHooks.inbox(handler)` 声明自己能收消息，没声明就是不支持。

## 5. 已知限制

- `subagent` 工具只在 PI 运行的主对话里注册，所以“主对话 → 子代理”这条通道只对 PI 主对话生效；Claude Code / Codex 作为主对话时用它们自己的子代理机制。问一下的 `subagent_status` 读同一份子代理记录，在这些运行时里通常是空的。
- 向子代理发消息只对 PI 子代理有效（`session.steer`），Claude Code / Codex 子代理明确拒绝。
- 提议卡片是新的界面部件，没有单独出过 mockup，样式沿用问一下面板现有的卡片和按钮，需要你看过再定。

## 6. 不做的事

- 主对话向「问一下」提问。
- 子代理向主对话“发消息”（只能提问，由并行副本回答）。
- 访客（p2p 共享）不开放 `ask.*`，与原先一致。

## 7. 代码落点

| 位置 | 变更 |
| --- | --- |
| `packages/protocol/src/ask.ts` | `AskProposal`、`AskAction`、`AskThread.proposals`、`AskTurn.actions` |
| `packages/protocol/src/index.ts` | `SubagentStep.kind` 增加 `message`；`ask.proposal` RPC |
| `packages/core/src/ask/service.ts` | 工具循环、提议、`decide()` |
| `packages/core/src/ask/store.ts` | 持久化提议 |
| `packages/core/src/host.ts` | 注入工具与投递、`ask.proposal` RPC |
| `packages/subagents/src/{runtime,pi-runner,types}.ts` | `progress`、`send`、`ask`、`inbox` |
| `apps/web/src/components/AskPanel.tsx`、`lib/ask.ts` | 提议卡片、动作行 |
| `apps/web/src/components/SubagentPanel.tsx` | `message` 步骤 |
