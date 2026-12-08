# 多 Agent 协同与三种对话模式的统一设计

日期：2026-12-08 · 状态：草案 · Mockup：docs/superpowers/mockups/2026-12-08-multi-agent.html

## 1. 现状

| 模式 | 载体 | 协同方式 | 痛点 |
| --- | --- | --- | --- |
| 个人助理 | 助理家目录里的主对话（`spaces.ts` personal） | `assistant_delegate` 把活派到项目，`delegatedRuns` 在主页列出 | 派出去的活只有“运行中/已完成”两种状态，看不到进度、产出和卡在哪 |
| 群组 | `GroupsView` + 每个 bot 在群目录里的隐藏会话 | `group_history` 读聊天记录、`task_*` 分派 | 协同靠翻聊天记录；任务和对话混在一起；看不出谁在等谁 |
| 项目工作区 | 工作空间里的会话，可开 worktree | `subagent`、`project_task` | 子 Agent 的过程不可见；多个会话改同一个项目时会冲突 |

三种模式各有一套“谁在干活、干到哪了、在等我什么”的表达方式（委派列表、群 running 点、TaskPanel），彼此不互通。

## 2. 核心思路：一个 Run 模型，三种视图

不新增模式，只在三种模式下面统一一个对象：**Run（一次有负责人的工作）**。

```ts
interface Run {
  id: string;
  title: string;
  owner: { kind: "assistant" | "bot" | "subagent" | "session"; id: string };
  origin: { mode: "personal" | "group" | "workspace"; id: string }; // 从哪里发起
  target?: { workspaceId: string; worktree?: string };            // 在哪里干活
  parent?: string; dependsOn?: string[];
  status: "queued" | "running" | "waiting_user" | "review" | "done" | "failed";
  todos: Todo[];            // 复用 todo_write
  result?: { summary: string; outputs: string[] }; // 完成时必须写
  cost: { tokens: number; credits: number; ms: number };
  sessionId: string;        // 点开看完整过程
}
```

- 助理委派、群任务（`task_create`）、`subagent`、`project_task` 都产生 Run，已有的 `delegated` 记录、群 task 和 todo 都映射到它。
- 现有会话不动，Run 只是索引层，可以在 core 里增量实现。

## 3. 三种模式各自的界面

### 3.1 个人助理：“秘书台”
- 主页分三栏：**等你**（问题、待审批）、**在办**（派出去的 Run 卡片：项目、进度条、当前 todo、花费）、**今日简报**。
- 主对话里委派后插入一张**活卡片**，实时更新状态，完成时展开结果摘要和产出文件，不用跳走。
- 助理可以把一件事拆给多个项目，卡片显示成一棵小树。

### 3.2 群组：“办公室”
- 中间是群聊，右侧新增**看板栏**（排队 / 进行中 / 待审 / 完成），卡片上显示负责人头像和 reviewer。
- 群聊里 bot 发的工具调用这类噪音默认折叠成一行“🔧 小李改了 3 个文件”。
- 顶部**成员状态条**：每个 bot 在干活、在等谁、空闲，一眼看出谁卡住了。
- **群黑板**：结构化的目标、结论、未决问题，bot 默认读它，不读完整聊天记录（替代 `group_history` 全量读取）。
- 做→审→打回做成固定流程，最多打回 N 轮，超过就转到“等你”。

### 3.3 项目工作区：“工位”
- 会话右侧面板（现有 sessionPanel）增加**子任务**分区：subagent、并行 Run 的列表，可以点开看过程。
- 同一项目里有其他会话或 Run 在改文件时，输入框上方提示“小李的 Run 正在改 src/api/*”。默认给每个 Run 开 worktree，由发起会话负责合并。
- TaskPanel 把子 Run 也算进进度。

## 4. 跨模式的公共部件

1. **等你收件箱**：合并助理的 pending、群里的审批、工作区的确认，按来源打标签。侧边栏常驻计数，SpaceSwitcher 上的红点也改用它。
2. **Run 抽屉**：任何地方点开一张 Run 卡片，都是同一个右侧抽屉（todo、时间线、产出 diff、花费、暂停/接管/改派）。
3. **活动中心**（Ctrl+J）：列出所有正在跑的 Run，不管从哪个模式发起，可以按项目或负责人筛选。
4. **预算**：Run 上报 token 和积分，接 Center 网关用量，按 Run 和群统计。

## 5. 落地顺序

| 阶段 | 内容 | 改动点 |
| --- | --- | --- |
| P1 | Run 索引（先映射 delegated 和群 task）、Run 卡片、Run 抽屉 | core 新增 runs store；`spaces.ts` delegatedRuns → runs |
| P2 | 等你收件箱，统一红点 | SpaceSwitcher `useUnseen`、助理 pending、群审批 |
| P3 | 群看板、成员状态条、工具噪音折叠 | `GroupChat`、`GroupsView` |
| P4 | 群黑板，结构化 result 强制写 | groups plugin、`task_update` |
| P5 | 工作区子任务面板、文件占用提示、活动中心、预算 | sessionPanel、worktree 管理 |
