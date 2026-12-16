# Bot 市场设计(第三稿:加入公开源收录)

状态:设计稿,待确认。界面见 `docs/mockups/bot-market.html`,确认后再动应用代码。

## 目标

在「编辑 bot」或「新建 bot」时可以把 bot 分享到市场。其他人在市场里挑选,加进自己的成员库,之后建群或拉人时直接选用。

## 现状(已核对代码)

- Bot 定义在 `plugins/groups/src/types.ts`,存在本机 `plugin-data/groups/bots.json`。预设只在首次启动时写入,之后就是普通 bot。
- 界面入口:群组列表底部的「成员库」弹层,点「编辑成员与预设」打开成员库对话框 (`GroupsView.tsx` 的 `BotsDialog`),点某个 bot 进入 `BotEditor`。群设置里也能编辑成员 (`GroupSettings.tsx`)。
- **本机成员名必须唯一**(不区分大小写,`store.ts:226` 抛 `name taken`)。名字也是群里 @ 的依据。
- 已有群组导出格式 `bambao-group`,其中 `botOf()` (`transfer.ts:17`) 就是一个 bot 去掉本机字段后的样子,但不带头像。导入时同名 bot 会被合并(`index.ts:251`)。
- Center 是 Fastify + Drizzle + Postgres。已有 `users.nickname`、`RateLimiter` (`context.ts`)、图片字节校验 (`community/routes.ts` 的 `sniff`)、管理端审计 `audit()`。

## 分享哪些字段

| 字段 | 分享 | 说明 |
|---|---|---|
| name, intro, persona | 是 | 核心内容 |
| image / hue | 是 | 头像是客户端已裁好的小图 data URL,服务端按字节校验类型,限制 200KB |
| runtime | 是 | 详情页醒目标注。对方本机没有这个运行环境时只提示,不阻止加入 |
| thinking | 是 | 作为推荐值 |
| model | 否 | 绑定个人网关,别人用不了。加入后用对方的默认模型 |
| modeId | 否 | 指向本机私有的 mode。分享时如果设了,确认层提示「这一项不会分享」 |
| id, createdAt, preset | 否 | 加入时重新生成 |

载荷沿用 `botOf()` 的字段名,另加 `image`,保证导出文件和市场是同一份格式。

## 谁付额度

**谁用,谁付。** 分享出去的只是一份配置(名字、简介、人设等),不带模型、网关或任何凭据。加入后 bot 复制到使用人本机,用使用人自己的默认模型和网关运行;走 Bambao 网关时扣的是使用人的积分。分享人和这些调用没有任何关系,也看不到别人的用量。

- 界面上写明:分享确认层写「别人用这个 bot 花的是他们自己的额度」;详情页写「用你自己的模型和额度运行」。
- 公开收录的 bot 同理,用的都是使用人的额度。
- 以后即使做付费 bot,付的也只是 bot 本身的钱,调用额度仍由使用人承担。

## 数据模型(Center)

```
market_bots              一个 bot 在市场里的身份
  id           uuid pk
  author_id    -> users.id
  status       pending | listed | hidden | rejected
  reject_note  text            驳回原因,作者可见
  category     text            固定列表:写作 / 调研 / 开发 / 创作 / 效率 / 其他
  forked_from  uuid null       从市场加入后改了再分享,记来源
  latest       int             当前对外展示的版本号
  adds         int default 0   加入次数
  created_at, updated_at

market_bot_versions      每次分享一份,不可改
  bot_id, version         pk(bot_id, version)
  name, intro, persona, runtime, thinking, hue, image
  note         text            这次改了什么
  status       pending | listed | rejected
  created_at

market_adds              加入记录,用于计数去重
  user_id, bot_id         pk(user_id, bot_id)
  version, created_at

market_reports
  id, bot_id, reporter_id, reason, created_at, handled_at
```

要点:

- 审核单位是版本。老版本已上架、新版本待审时,市场继续展示老版本,`latest` 只在新版本通过后前移。
- 加入的内容一定是审核过的那份。

## 接口(Center)

浏览公开(按 IP 限流);分享、加入计数、举报需要登录。

```
GET    /market/bots?q=&category=&sort=hot|new&cursor=   列表摘要(不含人设全文)
GET    /market/bots/:id                                 详情,含已上架版本全文
POST   /market/bots                                     首次分享,进入待审
POST   /market/bots/:id/versions                        分享更新(仅作者),进入待审
DELETE /market/bots/:id                                 作者撤下(置为 hidden)
POST   /market/bots/:id/add                             记一次加入(按用户去重),返回内容
GET    /market/mine                                     我分享的,含审核状态与驳回原因
POST   /market/bots/:id/report                          举报
admin: 待审列表 / 通过 / 驳回(带原因) / 下架,全部写审计
```

限流:每人每天分享 10 次;人设上限 8000 字;服务端也跑一遍密钥扫描,命中直接拒绝。

## 客户端

`Bot` 加两个可选字段:`market?: { id: string; version: number; mine: boolean }`。`mine` 区分「我分享的」和「从市场加入的」。

### 分享

1. 「编辑 bot」底部、「保存」左边加「分享到市场」。有未保存的修改时,先保存再分享。
2. 确认层:预览将公开的内容(头像、名字、一句话简介、人设全文、运行环境),选分类,写一句说明。模型和 agent mode 列为「不会分享」。
3. 本地扫描人设里疑似密钥、邮箱、手机号,命中就标出位置并禁用分享按钮。
4. 分享后编辑页顶部显示状态:「审核中」「已上架」「未通过:原因」。之后再改,按钮变成「分享更新」。
5. 未登录 Center 时,按钮点开后引导登录。

### 市场页与加入

- 入口:成员库弹层底部加「去市场挑选」;成员库对话框「新建 bot」旁加「从市场挑选」。
- 市场在群组页右侧主区域打开(和群聊同一位置),左侧群组列表不动。顶部搜索 + 分类 + 热门/最新,下面是卡片网格。卡片:头像、名字、简介、作者昵称、加入次数、运行环境不是 PI 时打一个标。
- 点卡片从右侧滑出详情:人设全文、运行环境、推荐思考力度、作者、更新说明、「加入成员库」、举报。
- 加入 = 写入本机 `bots.json`,成为普通 bot,可随意编辑删除。已加入的卡片显示「已在成员库」。
- **重名**:本机已有同名成员时,加入前弹出改名,默认建议「写手·作者昵称」,用户可改。不像导入那样合并,否则市场 bot 会被本地 bot 吞掉。
- 离线或 Center 不可用时,市场页显示「暂时连不上市场」,成员库不受影响。

## 安全与审核

人设会进入别人 agent 的系统提示。恶意人设(诱导泄露、诱导执行命令)是真实风险,带工具的 Claude Code / Codex 尤其要注意。

- 先审后上架,每个版本都审。
- 详情页完整展示人设,不折叠关键内容。
- 加入的 bot 不带任何权限,权限仍由本机群组设置和审批管。
- 举报 + 管理员一键下架。已加入的本地副本不会被远程删除或修改。
- 作者昵称公开,邮箱不公开。

## 公开源收录(第三稿新增)

市场冷启动时没人分享,空市场没人逛。网上已有大量公开、许可宽松的助手和提示词,由 Center 定时拉取,自动收录进市场。

### 候选源(2026-12-14 核实)

| 源 | 许可 | 规模 | 格式 | 适合度 |
|---|---|---|---|---|
| LobeHub 助手市场 `chat-agents.lobehub.com/index.zh-CN.json` | MIT | 505 个,有中文版 | JSON:title / description / tags / category / avatar(emoji),详情里 `config.systemRole` 就是人设 | 最高,第一批 |
| wshobson/agents | MIT | 199 个 | Claude Code 子代理 md:frontmatter(name / description / model)+ 正文 | 高,开发类,英文 |
| VoltAgent/awesome-claude-code-subagents | MIT | 182 个 | 同上 | 高,开发类,英文,与上一个有重叠 |
| prompts.chat (原 awesome-chatgpt-prompts) | 提示词数据 CC0 | 很多,质量参差 | CSV:act / prompt / contributor | 中,只取精选 |
| Fabric patterns | MIT | 267 个 | `patterns/*/system.md` | 低,它们是一次性任务,不是成员 |

第一期只接 LobeHub 中文索引和 wshobson/agents,其余进第二期。

### 怎么收录

- **在 Center 拉,不在客户端拉**:一处拉取、一处审核,客户端看到的是同一份目录,也避免每台机器各自打 GitHub 的限额。
- **映射**:每个源一个适配器,输出市场的 bot 格式。名字去掉空格和 @、截到 24 字;人设超过 8000 字的跳过;分类按源的分类映射到我们的 6 类;LobeHub 的 emoji 头像第一期不用,用名字首字的色块(第二期给 `Bot` 加 emoji 头像)。
- **作者与出处**:收录的 bot `author_id` 为空,另记 `source`(源 id)、`external_id`、`source_url`、`license`、原作者名。卡片显示「LobeHub 收录」,详情页写原作者、链接和许可证。MIT 要求保留版权声明,详情页和 Center 的「第三方声明」页都会列出。
- **上架策略**:源由管理员手动加入白名单。白名单源的新条目和上游更新,通过自动扫描(密钥、读取本地文件并上传、执行下载脚本之类的关键词)就直接上架;命中的进待审。管理员可以对任何一条一键下架。不逐条人工审,否则几百条审不过来。
- **同步**:Center 进程内每天同步一次,管理端也有「立即同步」。按 `external_id` 对齐:内容变了就记一个新版本;上游删了就下架。用户本地已加入的不受影响。
- **语言**:每条带 `lang`。市场默认按界面语言筛选,英文的可以切过去看。
- **排序**:收录的加入次数从 0 起,「热门」一开始是空的。加一个管理员可勾的「精选」,默认排序为精选优先、再按加入次数。

### 数据模型补充

```
market_sources            白名单源
  id, name, kind(lobehub | claude-subagents | csv), url, license,
  auto_list bool,         通过扫描是否直接上架
  enabled bool, last_sync_at, last_result

market_bots 增加列
  source_id    -> market_sources.id,null 表示用户分享
  external_id  text,      unique(source_id, external_id)
  source_url, origin_author, license, lang, featured bool
```

## 分期

- 第一期:分享、分享更新、审核、搜索浏览、详情、加入、重名改名、加入次数、举报、下架;收录 LobeHub 中文和 wshobson/agents,精选、来源筛选、管理端公开源页。
- 第二期:已加入的 bot 有更新时提醒并对比差异、评分、作者页;更多公开源(VoltAgent、prompts.chat 精选);emoji 头像。
- 第三期:整组分享(复用 `bambao-group` 格式)、积分付费 bot(只付 bot 本身,调用额度仍是使用人的)。

## 本稿已定的取舍(审稿时可推翻)

1. 先审后上架,稳定优先。
2. 允许分享 Claude Code / Codex 的 bot,但醒目标注。
3. 浏览不需要登录,分享需要登录。

## 第二稿相对初稿的修改

- 补上重名处理(初稿漏了,本机名字必须唯一)。
- 审核单位从 bot 改为版本,避免改一次就把已上架的 bot 撤回待审。
- 头像直接存在版本行,不走 `assets` 表,少一跳。
- 载荷对齐 `bambao-group` 的 `botOf()`。
- 更新提醒移到第二期,第一期只记来源。
- 界面用词对齐现有文案:成员库、人设、运行环境、思考力度;不用「安装 / 发布 / 版本」。
- 补上作者可见的审核状态和驳回原因、`forked_from`、服务端密钥扫描。
