# AI 创作工作台:设计

2026-12-10。在 Bambao 里做小说、漫画、视频创作和发布。参考 AI_Writer(写作管线)和 gongzuotai(漫画管线、生成队列、公众号草稿),按 Bambao 的插件方式重做,不整体移植。

## 1. 目标与不做什么

- 写小说:蓝图、分卷、角色、章节写作、剧情推演、伏笔、整体审查。
- 画图与漫画:分镜、角色一致性、逐格出图、拼页导出。
- AI 视频:剧本、分镜、关键帧、图生视频、配音、合成。
- 发布:首批支持微信公众号、番茄小说。
- 一开始就做面板界面;同时把能力暴露为工具,让各 runtime 的 Agent 也能调用。
- 不做:多用户、订阅、支付、邀请码(AI_Writer 的 SaaS 部分);图片编辑器和视频剪辑;本地模型推理。

## 2. 已定决定

| 事项 | 决定 |
| --- | --- |
| 作品存放 | 工作区里的文件夹,不用数据库 |
| 界面 | 第一阶段就做界面,是 Bambao 自己的原生 React 视图(见 §11),工具同步提供 |
| 首批发布平台 | 微信公众号、番茄小说 |
| 计费 | 不接 Center 积分。只有模型调用计费;用户配置了自己的网关就不收费。本设计不做用量上报 |

计费说明:费用只发生在 Bambao 平台网关(聊天网关和 media 设计稿里 readOnly 的平台 MediaProvider)。这些网关本身负责计量。创作插件只管调用模型,不记账,也不区分用户用的是哪种网关。media 设计稿里的估价和每日上限是成本护栏,保留,和计费无关。

## 3. 总体结构

```
plugins/
  media/          图片、视频生成核心(按 2026-12-09 设计稿,不重做)
  studio/
    src/
      works/      作品库与项目目录约定
      jobs/       长任务队列
      novel/      小说管线
      comic/      漫画管线
      video/      视频编排
      publish/    发布适配器:wechat-mp、fanqie
      index.ts    只注册 ctx.rpc 和 ctx.tools,不注册 ctx.panel / ctx.route
apps/web/src/components/studio/   界面(原生 React,见 §11)
```

- 两个内置插件:`media` 和 `studio`。小说、漫画、视频、发布是 `studio` 里的模块,不再拆成独立插件。这样侧栏只用一个 `pluginActive(plugins, "studio")` 判断,模块之间也不用经 `ctx.callPlugin` 绕一圈。`studio` 需要生成图片和视频时,通过 `ctx.callPlugin("media", ...)` 调用。
- 工具用 `ctx.tools.register` 注册(各 runtime 通用),前端调用用 `ctx.rpc`,模型调用用 `ctx.complete` / `ctx.runAgent`。
- 两个插件都加进 `plugins/builtin/src/index.ts` 的 `builtinPlugins`,放在「Workspace tools」一组,且在 `modes` 之前。

## 4. 作品存储(工作区文件夹)

```
<工作区>/works/
  <作品名>/
    work.json              类型、标题、创建时间、状态
    novel/
      novel.json           蓝图、分卷、角色、事件、伏笔
      chapters/001.md      章节正文
      chapters/001.meta.json  摘要、字数、状态、生成记录
    comic/
      comic.json           画风、角色设定(含参考图路径)、页与格
      pages/001/panel-01.png
      export/
    video/
      video.json           剧本、分镜、镜头状态
      shots/001.mp4
      export/
    publish/
      records.json         每次发布的平台、时间、结果、链接
    generated/             media 插件的产物
```

- 文件即真相:Agent 可以直接读写,用户可以用 git 管理。
- 所有 json 写入用「写临时文件再重命名」,防止中途中断损坏。
- `work.json` 带 `schemaVersion`,以后迁移时用。
- 一个作品可以同时有小说、漫画、视频三个子目录(小说改编漫画、视频)。

## 5. 长任务队列(`studio`)

借鉴 gongzuotai 的持久化队列和 AI_Writer 的长任务状态机。

```ts
interface StudioJob {
  id: string; work: string; kind: string;      // novel.chapter / comic.panel / video.shot / publish ...
  status: "queued"|"running"|"paused"|"done"|"failed"|"cancelled";
  progress?: { done: number; total: number; note?: string };
  attempt: number; error?: string;
  createdAt: number; updatedAt: number;
  input: unknown; output?: unknown;
}
```

- 落盘到插件数据目录 `jobs.json`;应用重启后把 `running` 恢复为 `queued` 继续。
- 并发限制按类别配置(文本、图片、视频各一个上限)。
- 支持暂停、取消、重试;失败保留原因,不静默重试会计费的调用。
- 状态变化通过 `ctx.stream.publish("jobs", ...)` 推给正在看的界面(`plugin.watch`);没有界面在看时只落盘。
- 无人值守的运行里:视频生成一律不允许,其余按 media 设计稿的护栏。

## 6. 小说(`novel`)

对应 AI_Writer 的写作管线,提示词和流程直接参考,因为是你自己的项目。

### 6.1 数据

- 蓝图:题材、世界观、主线、卷章规划。
- 角色:名字、设定、关系、阶段状态。
- 事件:时间线上的关键事件。
- 伏笔:埋设章节、预期回收章节、状态(未回收、已回收、废弃)。
- 章节:正文、摘要、状态(草稿、已审、定稿)。

### 6.2 工具

- `novel_create`、`novel_outline`(生成或修改蓝图、分卷)
- `novel_character`、`novel_event`、`novel_foreshadow`(增删改)
- `novel_write_chapter { work, chapter, brief? }`:构建上下文后写章节,写完生成摘要。
- `novel_plan_next { work, count }`:剧情推演,给出多个方案并评审,由用户或 Agent 选择。
- `novel_review { work, range }`:整体审查(设定冲突、伏笔遗漏、节奏),可选自动修复。
- `novel_polish { work, chapter }`:去 AI 痕迹,可复用现有 `novel-writing` 技能的规则。

### 6.3 上下文构建

已对照 AI_Writer 的 `HistoryContextBuilder` 和 `ChapterGenerationService`,实际做法如下,我们沿用:

- **历史分两段**:最近 N 章(`contentNumber`)放全文,更早的章节只放摘要。
- **摘要分组合并**:较早章节的摘要按组合并成一条消息,章数越多每组越大(<10 章约 1/2,<20 约 1/4,<30 约 1/6,<60 约 1/8,<120 约 1/10,更多约 1/20),越早越粗。
- **每章写完生成摘要**(`Abstracter`),存在章节元数据里,供后续章节使用。
- 在此之上再拼蓝图、世界观、本章涉及角色、相关事件、待回收伏笔。预算超出时先压缩摘要。

### 6.3.1 章节生成循环

AI_Writer 的单章流程是一个带重试的循环,我们照这个结构做:

1. 预校验剧情推演的章节号
2. 写手生成,校验章节号、语言纯度、字数(过短先扩写,再调整)
3. 审稿 Agent 审查,不通过则把意见和失败草稿累积成修改反馈,重写;超过重试上限则失败
4. 通过后只做一次格式化(标点、引号规范化)
5. 生成摘要、保存章节、更新角色/事件/分卷状态
6. 按管线开关依次执行:章节插图、触发下一章剧情推演、伏笔跟踪

每一步都是可单独开关的阶段。第 5 步的结构更新必须在下一章开始前完成,否则自动连写会读到过期设定。

### 6.3.2 初始化管线

新书初始化按阶段进行:世界观与蓝图 → 分卷 → 角色 → 事件(按卷分批生成)。每个阶段可单独重做,也可从某阶段开始重试。模型输出的 JSON 常常不完整,需要容错解析(抽取平衡的 JSON 对象、从残缺数组里捞出完整对象)。我们的 `novel_outline` 要内置这套容错解析。

### 6.4 面板

作品库、章节列表(状态、字数)、章节编辑器(生成、重写、局部改写)、角色与伏笔面板、审查报告视图。

### 6.5 后续

- 参考书分析与原创改编:用 `@bambao/knowledge` 检索。
- 多 bot 协作:用 groups 预设里的写手、评审分工。

## 7. 漫画(`comic`)

借鉴 gongzuotai 的 `comicgen`。

1. 分镜:从章节或文案拆成页、格、画面描述、台词。
2. 角色设定图:每个角色先生成设定图,用户确认后锁定,作为参考图复用。
3. 逐格出图:调用 `generate_image`,带上画风、角色参考图和格的描述。
4. 拼页:按版式把格排成页,叠加对话气泡和文字(文字由 HTML/Canvas 渲染,不让模型画字)。
5. 导出:长图、PDF、ZIP。

- 角色一致性依赖模型的参考图编辑能力。按 `MediaModel.caps.edit` 判断,不支持就明确提示用户换模型,不静默降级。
- 工具:`comic_storyboard`、`comic_character_sheet`、`comic_render_panel`、`comic_compose`、`comic_export`。
- 面板:分镜表、角色库、单格重绘、页预览。

## 8. 视频(`video`)

```
章节/文案 → 剧本 → 分镜 → 关键帧图 → 图生视频 → TTS 配音 → ffmpeg 合成
```

- 视频生成走 media 的 `generate_video` 和异步任务,能力来自第三方网关,不靠本地渲染。
- 关键帧复用漫画的角色设定,保证人物一致。
- 借鉴 BigBanana 的「关键帧驱动」:先生成每个镜头的首帧(可选尾帧),确认后再做图生视频或首尾帧插值。每个镜头生成前读取当前场景图和角色对应服装图,避免不连戏。镜头的运镜从一份固定的运镜词表里选(推拉摇移、环绕、跟踪、仰俯等约 27 种)。
- 借鉴 huobao-drama 的视频任务:视频生成是持久化的异步任务,轮询(约每 10 秒,上限 300 次),重启后恢复未完成任务;本地图片转 base64 再提交;分镜提示词按「动作、对白、运镜、景别、角度、场景、氛围、情绪、音效、风格、画幅」固定顺序拼装。
- 成片:每个镜头一段视频,按时间线用 ffmpeg 合并,再叠配音和字幕。
- 配音和合成:TTS 用已有语音能力或网关;合成用 ffmpeg,可复用 `make-video` 技能。
- 每个镜头独立状态,可单镜头重做。视频生成默认要用户确认(media 设计稿的护栏)。
- 工具:`video_script`、`video_storyboard`、`video_render_shot`、`video_compose`。
- 不引入 gongzuotai 自带的 Remotion,它有商用许可风险。

## 9. 发布(`publish`)

```ts
interface PublishTarget {
  id: string; name: string;
  capabilities: { draft: boolean; publish: boolean; kinds: ("article"|"chapter")[] };
  authStatus(): Promise<"ok"|"expired"|"none">;
  login?(): Promise<void>;
  submit(item: PublishItem, mode: "draft"|"publish"): Promise<PublishResult>;
}
```

### 9.1 微信公众号(`wechat-mp`)

- 走官方接口:获取 access_token、上传素材(封面和正文图片)、新增草稿。参考 gongzuotai。
- 默认只创建草稿,由用户到公众号后台确认群发。
- 需要用户提供 AppID 和 AppSecret(存放方式见 §10)。
- 注意公众号接口对服务器出口 IP 有白名单要求,需在设置页提示。

### 9.2 番茄小说(`fanqie`)

- 没有公开发布 API。AI_Writer 的做法是:主服务只是个 HTTP 客户端,把标题、正文、cookie 发给一个独立的无头浏览器发布服务,登录靠扫码、会话 cookie 存库。我们改成本机执行:用 Bambao 的 `browser` 插件加用户自己扫码登录后的会话,不需要独立服务,也不保存账号密码,只存会话。
- 做成「填好内容、停在发布前」:自动打开作家后台、新建章节、填入标题和正文,然后由用户确认点击发布。不做无人值守的全自动发布。
- 风险:可能违反平台条款,账号可能被风控,后台改版会让流程失效。设置页和首次使用时要明确提示;选择器放在一个独立配置里,便于改版后修补。
- 失败要截图留证并写入发布记录,不重复提交。

### 9.3 发布记录

`publish/records.json` 记录平台、作品、章节、模式、时间、结果、链接。同一章节再次发布前提示已发布过,避免重复。

## 10. 安全与隐私

- 平台凭证(公众号 AppSecret、番茄会话)写入插件数据目录,权限 0600,任何 RPC 都不回传明文,不进日志。
- 发布动作始终需要用户确认(草稿除外),不在无人值守运行里执行。
- 上传到第三方的只有用户选中的内容。
- 浏览器自动化的会话用独立的浏览器配置,不读取用户日常浏览器的 Cookie。

## 11. 界面接入

mockup:`docs/superpowers/mockups/2026-12-10-creation-studio.html`(已确认)。

### 11.1 照 veil 的做法:插件不出界面

插件 SDK 只有 `ctx.panel()`(iframe)这一种界面能力,iframe 不跟随主题和换肤,还需要免登录的 HTTP 路由(v0.6.4 已把 veil 的这类漏洞删掉)。所以:

- `studio` 和 `media` 只注册 `ctx.rpc()` 和工具,不注册 `ctx.panel()` 和 `ctx.route()`。
- 界面写在 `apps/web/src/components/studio/`,通过 `client.rpc("plugin.call", { plugin: "studio", method, params })` 调用,走已鉴权的 WebSocket。参考 `lib/git.ts` 的写法封装成 `components/studio/api.ts`。
- 目录按群组页(`components/groups/`)组织:`StudioView.tsx`(整体布局)、`WorkList.tsx`、`NovelPane.tsx`、`ComicPane.tsx`、`VideoPane.tsx`、`PublishPane.tsx`、`JobsPane.tsx`、`SidePanels.tsx`、`api.ts`、`copy.ts`(中英文案)。

### 11.2 挂进 Bambao

- `lib/store.ts`:`View` 类型加 `"studio"`。
- `App.tsx`:主区域分支加 `view === "studio" ? <StudioView />`,和 `groups` 一样做整页,不进 `Modal`;`pluginActive(plugins, "studio")` 为假时退回对话。右侧文件查看器 `WorkbenchPanel` 保留,`SubagentPanel` / `SessionPanel` 不显示。
- `Sidebar.tsx`:在 `tools` 列表里按 `pluginActive(plugins, "studio")` 加「创作」入口,图标用 lucide `PenLine`;有任务在跑时右侧显示转圈的 `LoaderCircle`(和会话运行中一样)。
- `CommandPalette.tsx`:加「打开创作」。
- 图片与视频网关不在工作台里做设置页,按 media 设计稿并进「设置 › 网关」(`GatewaysView`)。

### 11.3 布局

和群组页一致:

- 左栏 `w-72 border-r hairline`,顶部 `h-12`:作品列表、分区(小说、漫画、视频、发布、任务)、当前分区的子列表(章节、页、片段)。
- 中栏:按分区切换。顶部 `h-12` 放标题、状态和主操作;主操作用 `Button variant="accent"`(生成本章、渲染本页、合成成片)。
- 右栏 320px:辅助面板,每块用 `Collapse` 折叠,整栏可隐藏。
- 手机(`useIsMobile()`):先列表后详情,右栏改为底部弹出层。

### 11.4 只用现有样式和组件

- 颜色只用 `ink-*`、`ember-*`、`moss-400` / `sky-400` / `rose-400`;字号只用 `text-xs` 到 `text-xl` 五档;边框用 `hairline`;浮层用 `bg-pop`。这样亮暗主题和换肤自动跟随。
- 组件只用 `ui.tsx` 里已有的:`Button`、`Input`、`Textarea`、`Select`、`Field`、`Badge`、`Empty`、`Collapse`、`Dialog`,提示用 `Toasts`。
- 状态标签固定用 `Badge` 的五种色调:草稿/未写 muted,已审 sky,定稿/完成 moss,运行中 ember + `LoaderCircle`,等你确认 ember + 操作按钮,失败 rose。
- 视频费用确认用 `Dialog`,内容是模型、时长、估价、今日已用 / 每日上限,按钮有「取消」「此模型不再询问」「确认生成」。

### 11.5 刷新

- 任务进度:界面 `plugin.watch` 订阅 `studio` 的 `jobs` 主题,收到就更新,不轮询。
- 作品文件变化:Agent 在对话里改了章节或设定,`studio` 调 `ctx.notifyChanged()`,界面重新拉取当前作品。
- 关闭页面不影响任务继续。

## 12. 分期

1. **M1 媒体核心**:media 设计稿的第 1 和第 2 期(含护栏)。
2. **M2 工作台骨架**:`studio` 面板框架、作品库、项目目录约定、任务队列。
3. **M3 小说**:数据模型、蓝图、章节写作与上下文构建、面板(先 N1,再剧情推演、伏笔、审查、去 AI 味)。M3 不依赖图片能力,可与 M1 并行。
4. **M4 漫画**:分镜、角色设定、逐格出图、拼页导出。依赖 M1、M2。
5. **M5 视频**:剧本、分镜、关键帧、出片、合成。依赖 M1、M2、M4。
6. **M6 发布**:先 `wechat-mp`,再 `fanqie`。公众号只依赖 M2 和小说章节,可以提前到 M3 之后。
7. **M7 增强**:参考书分析、多 bot 协作、media 设计稿的扩展适配器。

## 13. 待确认

- 插件拆分已定:`media` 和 `studio` 两个,小说、漫画、视频、发布是 `studio` 的模块(§3)。
- 番茄小说的自动化范围是否只做到「填好内容」。我建议是。
- `huobao-drama` 和 `BigBanana-AI-Director` 已读,结论写进 §8。两者许可证都是 CC BY-NC-SA 4.0(非商用、相同方式共享),只借鉴流程和思路,不复制代码和提示词原文;如果 Bambao 以后要商用,这一点要提前注意。
- AI_Writer 的核心服务已读(初始化管线、章节生成循环、上下文构建、剧情推演、审查、远程发布),结论写进 §6.3 和 §9.2。还没读的是提示词本身(Agent 提示词定义)和伏笔跟踪的细节,M3 开工时再读。
- 剧情推演(多方案并发生成、再由评审选最优)和整体审查(按章顺序审、可一键按意见修复)的细节,按 AI_Writer 的 `GenerateAndSelectBestPlotDeductionAsync` 和 `ReviewNovelAsync` 实现,M3 时展开。
