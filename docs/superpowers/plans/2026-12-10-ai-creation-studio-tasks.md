# AI 创作工作台:任务清单

2026-12-10。依据:

- 设计稿 `docs/superpowers/specs/2026-12-10-ai-creation-studio-design.md`(下称「设计稿」)
- 图片与视频设计稿 `docs/superpowers/specs/2026-12-09-media-generation-design.md`(下称「media 设计稿」)
- 界面 mockup `docs/superpowers/mockups/2026-12-10-creation-studio.html`

约定:

- 每个任务都要有测试(`plugins/<name>/test/*.test.ts`,vitest)并通过 `pnpm typecheck`。界面任务在亮暗主题、至少两种换肤、手机宽度下各看一遍。
- 新插件的 `package.json` 照 `plugins/todos/package.json` 写,加进 `plugins/builtin/package.json` 依赖和 `plugins/builtin/src/index.ts` 的 `builtinPlugins`(放在「Workspace tools」组,`modes` 之前)。
- 插件不注册 `ctx.panel` / `ctx.route`;界面全部写在 `apps/web`(设计稿 §11)。
- 凭证、API Key 只存插件数据目录,权限 0600,RPC 只返回打码值,不进日志。
- 发版时按惯例写 `.github/release-notes/v<版本>.md`。

依赖关系:

```
M1 媒体核心 ──┬──────────────► M4 漫画 ──► M5 视频
M2 工作台骨架 ┼─► M3 小说 ──┬─► M6 发布
              └────────────┴─► (M4、M5 也依赖 M2)
```

M1 和 M2、M3 可以并行。

---

## M1 媒体核心(`plugins/media`)

对应 media 设计稿 §10 的第 1、2 期和第 3 期中的设置页部分。

- [ ] **M1.1 插件骨架**
  - 建 `plugins/media`,接入 `builtinPlugins`。
  - 类型:`MediaProvider`、`MediaModel`、`MediaAdapter`、`MediaRequest`、`MediaAsset`(media 设计稿 §2、§3)。
  - 验收:插件能加载,在「设置 › Bambao 插件」里可见、可关闭。
- [ ] **M1.2 配置存储与 RPC**
  - 用 `createJsonStore` 存 `providers.json` 和 `settings.json`(默认图片模型、默认视频模型、每日上限、视频确认开关、「不再询问」的模型列表)。
  - RPC:`listProviders`、`saveProvider`、`deleteProvider`、`testProvider`、`getSettings`、`saveSettings`。返回时 apiKey 打码。
  - 测试:读写往返、打码、文件权限 0600。
- [ ] **M1.3 `openai-images` 适配器**
  - 支持文生图、带参考图的编辑(`/v1/images/edits`),解析 `b64_json` 和 `url` 两种返回。
  - 测试:对假服务器验证请求体、两种返回、错误(额度、审核、参数不支持)要转成可读的原因。
- [ ] **M1.4 产物保存**
  - 保存到工作区 `generated/<时间>-<提示词摘要>.<扩展名>`;返回的是临时 URL 时立刻下载。
  - 设计稿 §4:作品相关的生成可以传入目标目录(如 `works/<作品>/comic/pages/003/`),由调用方决定。
  - 测试:文件名清洗、下载失败的处理。
- [ ] **M1.5 `generate_image` 工具和 `generate` RPC**
  - 工具参数按 media 设计稿 §5;同步等待上限 2 分钟;返回图片内容和保存路径。
  - 同时提供 RPC `generate`,供 `studio` 经 `ctx.callPlugin("media", "generate", ...)` 调用。
  - 没配置提供方时返回「设置 › 网关 › 图片与视频」的指引。
- [ ] **M1.6 成本护栏骨架**
  - 按估价累计「今日已用」,超过每日上限拒绝并说明原因。
  - 无人值守运行(`hasUI` 为假)里拒绝视频,图片受上限约束。
  - 失败不自动重试会计费的调用。
  - 测试:上限、跨日清零、无人值守分支。
- [ ] **M1.7 异步任务存储与轮询**
  - `jobs.json`:id、提供方、模型、提示词、状态、taskId、产物路径、估价。
  - 重启后继续轮询未完成任务;超过 30 分钟标为失败。
  - 状态变化 `ctx.stream.publish("jobs", ...)`。
- [ ] **M1.8 `generate_video` 和 `media_job` 工具**
  - 视频最多等 90 秒,未完成返回任务 id。
  - 视频调用前确认:有界面时用 `ui.confirm` 显示模型、时长、估价、今日已用 / 上限;模型在「不再询问」列表里则跳过。
- [ ] **M1.9 `openai-videos`、`gemini`(Imagen + Veo)、`fal` 适配器**
  - 每个适配器一个文件加一组假服务器测试。
- [ ] **M1.10 设置页「图片与视频」分组**
  - 在 `apps/web/src/components/GatewaysView.tsx` 里加分组:提供方列表、添加(选协议后预填常见地址和模型)、测试连接、默认模型、每日上限、视频确认开关。
  - 只用 `ui.tsx` 组件。

## M2 工作台骨架(`plugins/studio` + `apps/web/src/components/studio`)

- [ ] **M2.1 插件骨架**
  - 建 `plugins/studio`,目录按设计稿 §3(`works/`、`jobs/`、`novel/`、`comic/`、`video/`、`publish/`),接入 `builtinPlugins`。
- [ ] **M2.2 作品存储**
  - 工作区 `works/<作品名>/` 的目录约定和 `work.json`(含 `schemaVersion`),设计稿 §4。
  - 所有 json 写入用「写临时文件再重命名」。
  - RPC:`listWorks`、`createWork`、`renameWork`、`deleteWork`(删除前由界面二次确认)、`getWork`。
  - 测试:建、改名、作品名清洗(去掉路径分隔符和 `..`)、原子写入、损坏 json 的报错。
- [ ] **M2.3 长任务队列**
  - `StudioJob` 类型和状态机(设计稿 §5):queued / running / paused / done / failed / cancelled。
  - 落盘 `jobs.json`,重启时 running 回到 queued。
  - 按类别并发上限(文本、图片、视频)。
  - RPC:`listJobs`、`pauseJob`、`resumeJob`、`cancelJob`、`retryJob`。
  - 推送:`ctx.stream.publish("jobs", ...)`。
  - 测试:状态转换、并发上限、重启恢复、取消时中止进行中的调用。
- [ ] **M2.4 文件变化通知**
  - 作品目录里的文件被改动(Agent 写章节等)后调 `ctx.notifyChanged()`。先做「studio 自己的写入和工具调用后通知」,监听外部改动放到后面。
- [ ] **M2.5 界面接入**
  - `lib/store.ts` 的 `View` 加 `"studio"`。
  - `App.tsx` 加整页分支,不进 `Modal`;插件关闭时退回对话。
  - `Sidebar.tsx` 加「创作」入口(lucide `PenLine`),有任务在跑时显示 `LoaderCircle`。
  - `CommandPalette.tsx` 加「打开创作」。
  - `components/studio/api.ts`:参照 `lib/git.ts` 封装 `plugin.call`,加 `plugin.watch` 订阅 `jobs`。
- [ ] **M2.6 `StudioView` 布局**
  - 左栏(作品列表、分区、子列表)、中栏、右栏(`Collapse` 折叠,整栏可隐藏)。
  - 手机:先列表后详情,右栏改为底部弹出层。
  - 新建作品用 `Dialog`;空状态用 `Empty`。
  - `copy.ts` 中英文案。
- [ ] **M2.7 任务分区 `JobsPane`**
  - 进度条、暂停、取消、重试、按分区和状态筛选,按 mockup。

## M3 小说(`studio/src/novel` + `NovelPane`)

开工前先读 AI_Writer 的 Agent 提示词定义和伏笔跟踪细节(设计稿 §13)。

- [ ] **M3.1 数据模型**
  - `novel.json`:蓝图、世界观、分卷、角色、事件、伏笔;`chapters/NNN.md` 和 `NNN.meta.json`(摘要、字数、状态、生成记录)。设计稿 §4、§6.1。
- [ ] **M3.2 容错 JSON 解析**
  - 抽取平衡的 JSON 对象、从残缺数组里捞出完整对象(参照 AI_Writer `PipelineInitializationService` 的做法)。
  - 测试:用若干残缺输出样例。
- [ ] **M3.3 初始化管线**
  - 世界观与蓝图 → 分卷 → 角色 → 事件(按卷分批)。每阶段可单独重做、可从某阶段重试。设计稿 §6.3.2。
  - 每阶段作为一个 `StudioJob`。
- [ ] **M3.4 上下文构建**
  - 最近 N 章全文 + 更早章节摘要分组合并(分组规则见设计稿 §6.3),再拼蓝图、本章角色、相关事件、待回收伏笔;按预算裁剪。
  - 测试:分组大小、预算裁剪。
- [ ] **M3.5 章节生成循环**
  - 设计稿 §6.3.1 的六步,写手和审稿两次模型调用,带重试上限和累积修改意见。
  - 写完生成摘要、保存、更新角色/事件/分卷状态,然后按开关执行后续阶段。
- [ ] **M3.6 工具**
  - `novel_create`、`novel_outline`、`novel_character`、`novel_event`、`novel_foreshadow`、`novel_write_chapter`(设计稿 §6.2)。
- [ ] **M3.7 `NovelPane` 和右栏**
  - 章节列表(状态 Badge、字数)、正文编辑(保存回 md)、「生成本章」「审查本章」、本章设置面板。
  - 选中一段后的「改写 / 扩写 / 润色 / 换个说法」浮条。
- [ ] **M3.8 剧情推演**
  - 多方案并发生成、评审选最优、可手动采用(参照 `GenerateAndSelectBestPlotDeductionAsync`)。工具 `novel_plan_next`,右栏「剧情推演」面板。
- [ ] **M3.9 伏笔跟踪**
  - 写完章节后自动识别埋设和回收;右栏「伏笔」面板。
- [ ] **M3.10 整体审查与修复**
  - 按章顺序审查(设定冲突、伏笔遗漏、节奏),一键按意见修复。工具 `novel_review`,右栏「审查」面板,可在正文里定位。
- [ ] **M3.11 去 AI 味**
  - 工具 `novel_polish`,复用 `novel-writing` 技能的规则。

## M4 漫画(`studio/src/comic` + `ComicPane`)

依赖 M1(图片)和 M2。

- [ ] **M4.1** `comic.json` 数据模型:画风、角色(含参考图路径和锁定状态)、页、格。
- [ ] **M4.2** 分镜:从章节或文案拆成页、格、画面描述、台词。工具 `comic_storyboard`。
- [ ] **M4.3** 角色设定图:生成、用户确认后锁定为参考图。工具 `comic_character_sheet`。模型不支持参考图编辑(`caps.edit`)时在界面上明确提示。
- [ ] **M4.4** 逐格出图:每格一个 `StudioJob`,带画风、参考图、格描述。工具 `comic_render_panel`。
- [ ] **M4.5** 拼页与文字:按版式合成页,对话气泡和文字由界面渲染,不让模型画字。工具 `comic_compose`。
- [ ] **M4.6** 导出长图、PDF、ZIP。工具 `comic_export`。
- [ ] **M4.7** `ComicPane`:页的格子预览、单格重绘、本页设置和角色参考图面板。

## M5 视频(`studio/src/video` + `VideoPane`)

依赖 M1(视频)、M2、M4(角色参考图)。

- [ ] **M5.1** `video.json` 数据模型:剧本、场景、镜头(景别、运镜、时长、首帧/尾帧、状态)。
- [ ] **M5.2** 剧本与分镜:从章节生成剧本,再拆镜头;按目标时长规划镜头数。运镜从固定词表选。工具 `video_script`、`video_storyboard`。
- [ ] **M5.3** 关键帧:先出首帧(可选尾帧),带场景图和角色服装图;用户确认后再生成视频。
- [ ] **M5.4** 镜头视频:图生视频或首尾帧插值,经 media 的异步任务;每个镜头可单独重做。工具 `video_render_shot`。
- [ ] **M5.5** 配音和字幕:TTS,字幕按台词时间轴生成。
- [ ] **M5.6** 合成:ffmpeg 按时间线合并镜头、叠配音和字幕。工具 `video_compose`。缺少 ffmpeg 时给出安装指引。
- [ ] **M5.7** `VideoPane`:镜头卡片、镜头设置面板、费用估算面板,费用确认用 `Dialog`(估价、今日已用 / 上限、「此模型不再询问」)。

## M6 发布(`studio/src/publish` + `PublishPane`)

公众号只依赖 M2 和 M3 的章节,可以在 M3 完成后先做。

- [ ] **M6.1** `PublishTarget` 接口和 `publish/records.json`(设计稿 §9、§9.3)。同一章节再次发布前提示已发布过。
- [ ] **M6.2** 公众号凭证:AppID / AppSecret 存插件数据目录,RPC 只返回打码值;显示当前出口 IP 供加白名单。
- [ ] **M6.3** 公众号发布:access_token(缓存并提前刷新)、上传封面和正文图片、Markdown 转公众号 HTML、新增草稿。只建草稿。
  - 测试:对假服务器验证 token 刷新、图片上传、草稿创建、错误码转可读原因。
- [ ] **M6.4** 番茄小说登录:用 `browser` 插件打开作家后台,用户扫码,保存会话(独立浏览器配置,不读日常浏览器的 cookie,不存账号密码)。
- [ ] **M6.5** 番茄小说填稿:打开新建章节、填标题和正文,停在发布前由用户确认。选择器放在独立配置文件里;失败截图写进发布记录,不重复提交。首次使用时显示风险提示。
- [ ] **M6.6** `PublishPane`:平台卡片、发布内容和凭证面板、发布记录,按 mockup。

## M7 增强(之后再拆)

- 参考书分析与原创改编(用 `@bambao/knowledge` 检索)。
- 多 bot 协作写作(groups 预设里的写手、评审)。
- media 设计稿第 4 期的扩展适配器(custom、dashscope、ark、kling、minimax、zhipu 等)。
- 外部改动作品文件的监听(M2.4 的后半)。
