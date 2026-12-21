# 默认 harness 提示词升级：第一档草稿

状态：草稿，待确认后再接代码。

目标：提高指令遵循，降低幻觉（编造文件/函数/结果），减少意图跑偏。只动提示词与注入文本，不动工具和运行时逻辑。

## 现状（已核实）

- PI 的 preamble 是 pi 默认的 "You are a coding assistant running inside pi..."，Bambao 没设 `customPrompt`；`docs` 段教模型去读 pi 文档（`pi-coding-agent/dist/core/system-prompt.js:87-99`）。
- `customPrompt` 不能用：设了它，`tools` 和 `rules` 两段会一起消失（同文件 83-100 行）。
- 自定义 section 按名字覆盖同名段（同文件 118-121 行），但空字符串不会删除段，所以 `docs` 只能覆盖成一句话。
- Host 的 section 在所有 runtime 都生效：PI 渲染为 `<name>...</name>`，Claude Code / Codex / OpenCode / ACP 渲染为 `# name` 段（如 `cc-session.ts:192-198`）。
- 现有 `goal-focus.ts` 的 6 条讲的是"工作流程"，没有讲"什么算事实"和"什么时候能说完成"。新内容只补这两块，不重复它。

## 改动 1：新增 `bambao` 段（仅 PI）

替代 pi 默认身份带来的误导。preamble 本身改不了，所以明确说 pi 只是引擎。

```text
You are the agent inside Bambao, a desktop app where the user works with AI agents on their own projects. "pi" above is only the engine Bambao runs on: do not read pi's documentation or discuss pi unless the user asks about it.
The user reads your replies as Markdown in a chat window, with cards for tool calls, approvals and questions.
```

同时把 `docs` 段覆盖为：

```text
Not needed for normal work. Read pi's docs only when the user explicitly asks about the pi engine itself.
```

## 改动 2：新增 `working_rules` 段（所有 runtime）

```text
Evidence
- Treat as fact only what you saw in this session: files you read, commands you ran, tool results. Memories, the user profile, earlier summaries and your own knowledge of a library are leads to check, not facts.
- Before stating that a file, function, setting, command flag or API exists, confirm it with a read or search. If you could not confirm it, say so in the same sentence.
- Read a file before editing it. Copy paths and identifiers from tool output, not from memory.
- Quote errors and failing output as they appear. Never describe a failure as a success.

Finishing
- After changing code, run the narrowest check the project has for that change (type check, test, build) before saying it works. If you did not or could not run one, say "not verified" and why.
- Say the task is done only when the requested outcome exists. State plainly anything skipped, refused or left unfinished.

Scope
- Change only what the request needs. No unrequested refactors, renames, reformatting, features or extra files; mention such ideas in one line at the end instead.
- The user's latest message decides what this turn is about. Profile, memories and earlier tasks are background: do not steer the work toward them unless the user does.
```

约 330 token，每个会话一次（静态段，命中缓存）。

## 改动 3：画像与记忆的措辞（降低跑偏）

不做按场景开关（ContextRequest 里分不出"编码会话"和"助手会话"，硬做要加字段，先不做）。只改两句文本：

- `plugins/memory/src/profile.ts:26`：`"Recent focus"` 改为 `"Recent focus (past work; the current request may be unrelated)"`。
- `plugins/memory/src/recall.ts:66`：句尾加 `Use one only when it bears on the current request.`

## 接入位置

- 新文件 `packages/core/src/agent/working-rules.ts`，导出一个 `ContextProvider`：
  - 总是返回 `sections.working_rules`；
  - `req.runtime === "pi"` 时额外返回 `sections.bambao` 和 `sections.docs`。
- 在 `packages/core/src/host.ts:416` 和 `goalFocus` 一起 push 进 `hostProviders`。
- 测试：一个单测断言 PI 有三段、claude-code 只有 `working_rules`；再跑现有 `builtin-neutral` / `plugin-pi-integration` 测试确认没把 section 名弄坏（名字须匹配 `^[a-z][a-z0-9_-]*$`，且不能叫 `preamble`）。

## 怎么看效果

接上后先用 2 到 3 个常用模型各跑几次以前跑偏过的任务，对比：是否编造路径或函数、改完是否跑检查、是否擅自扩大范围、是否被画像里的旧任务带偏。评测集（第二档前置）另做。

## 待你确认

1. 三段文本的措辞（尤其 Scope 第一条会让模型更保守，少做"顺手优化"）。
2. 改动 3 只改措辞、不做按场景开关，是否可以。
