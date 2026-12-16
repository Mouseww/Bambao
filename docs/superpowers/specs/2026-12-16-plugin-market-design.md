# Bambao 插件市场设计（第一稿）

状态：设计稿，待确认。界面见 `docs/mockups/plugin-market.html`，确认后再动应用代码。

## 目标

让 Bambao 插件可以像 bot 一样在市场里流通：

- **上传**：作者把本机的插件（手写或「用 AI 生成插件」做出来的）发布到市场，之后可以发新版本。
- **分析**：每个版本上架前自动分析代码，算出它注册了什么、用了哪些系统能力、连哪些网址、有没有可疑写法；安装前把结果用大白话展示给用户。
- **安装**：用户在市场里搜索、查看分析报告、确认权限后一键安装，不用重启；之后可以更新、停用、卸载。

## 现状（已核对代码）

- 插件分三种来源（`PluginInfo.source`）：`builtin`（随应用打包，`plugins/*`，经 `@bambao/builtin-plugins` 加载）、`config`（配置里写的包名）、`directory`（`<dataDir>/plugins/<name>/`）。
- 本地插件由 `PluginHost.install({ name, files, version })` 写入并热加载（`packages/core/src/plugin-host.ts`）：失败会回滚到旧版本；只能是文本文件，最多 40 个、合计 1MB，不许 `package.json`、`node_modules`、`..`。入口 `index.js` 默认导出 `{ name, version, setup(ctx) }`，只能 import Node 内置模块和自身的相对文件。
- 现有 30 个内置插件几乎都依赖 `@bambao/plugin-sdk`、`@bambao/protocol`、`typebox`、`@earendil-works/*` 等包，不少还有写在 `apps/web` 里的专属界面（创作、群组、语音、宠物）。它们**不能**原样上架。
- 设置里已有两个页面：「Bambao 插件」（`PluginsView.tsx`，管理已加载插件、用 AI 生成插件）和「PI 插件市场」（`MarketView.tsx`，装 PI 扩展包）。
- Bambao-Center（Fastify + Drizzle + Postgres）已有 bot 市场：`market_bots / market_versions / market_adds / market_reports` 四张表、`scan.ts` 文本扫描、待审核与驳回、举报、管理端审计；客户端经 `market-api.ts` 调用，登录态复用 Center 账号。

## 范围拆分

这件事其实是三块，彼此独立，按顺序做：

1. **市场本体（本文）**：包格式、Center 存储与审核、静态分析、客户端发布 / 安装 / 更新 / 卸载。只收「本地插件」规格的包，也就是现在 `bambao_plugin_install` 能装的那种。
2. **内置插件迁移（另写一份设计）**：让宿主给本地插件提供 `@bambao/plugin-sdk`、`typebox` 等模块，再把界面不在 web 端、依赖少的可选插件（如 `suggestions`、`logs`、`terminal`、`ssh`、`choice`）打包成市场包，从安装包里移出去。带专属界面的（创作、群组、语音、宠物）要等插件能自带界面后再说。
3. **运行时权限隔离（以后）**：用 Node 权限模型或独立进程真正限制插件能做什么。在此之前，权限只是「申报 + 分析核对 + 人工审核」，不是强制的沙箱，界面上要说清楚。

第 1 块做完，内置插件照旧随应用打包，在「已安装」里标「内置」，不出现在市场里。

## 方案比较

| | A. Center 托管（推荐） | B. GitHub 索引仓库 | C. npm 包 |
|---|---|---|---|
| 上传 | 应用内一键发布 | 提 PR 加一条索引 | `npm publish` |
| 分析与审核 | 上传时自动分析，管理端人工审核 | GitHub Action 分析，靠 PR review | 无法拦截 |
| 安装 | 应用内一键，校验哈希 | 从 git 拉取 | 从 npm 拉取，依赖链不可控 |
| 下架 / 撤回 | Center 标记撤回，客户端自动停用 | 删索引，已装的不知道 | 做不到 |
| 作者门槛 | Center 账号 | GitHub 账号 + 会提 PR | npm 账号 + 会打包 |

选 **A**：bot 市场已经证明这条路走得通，表结构、审核、举报、管理端都能照搬；而且只有 A 能做到「撤回后已安装的用户自动停用」，这是没有沙箱时最重要的兜底。

## 包格式

一个版本就是一份 JSON，和 `PluginHost.install` 的入参一一对应：

```json
{
  "format": "bambao-plugin",
  "formatVersion": 1,
  "manifest": {
    "name": "weather",
    "version": "1.2.0",
    "displayName": "天气查询",
    "description": "加一个查询城市天气的工具",
    "category": "tools",
    "icon": "🌤",
    "license": "MIT",
    "homepage": "https://github.com/...",
    "minAppVersion": "0.51.0",
    "permissions": { "capabilities": ["tools", "network"], "hosts": ["api.open-meteo.com"] }
  },
  "files": [{ "path": "index.js", "content": "..." }]
}
```

- `name`：市场内唯一，规则同本地插件文件夹名；内置插件的名字保留，不能占用。
- `version`：semver，同一插件只能递增。
- `category`：固定列表：工具 / 面板 / 集成 / 写作 / 开发 / 效率 / 其他。
- `icon`：一个 emoji，或不超过 64KB 的图片（服务端按字节校验类型，沿用 bot 头像的校验）。
- `permissions`：作者申报，分析结果必须是它的子集（见下）。
- 限制沿用本地插件：只收文本文件，最多 40 个、合计 1MB。
- 哈希：对 `manifest + files`（按路径排序后规范化序列化）算 SHA-256，存在 Center，客户端安装时自己再算一遍核对。

## 权限（能力）

用户在安装前看到的是这一份清单，每项一句大白话：

| 能力 | 怎么判定 | 给用户看的话 |
|---|---|---|
| `tools` | 调用 `ctx.tools.register` | 给 AI 增加工具：{工具名列表} |
| `commands` | `pi.registerCommand` | 增加斜杠命令：{命令列表} |
| `panels` | `ctx.panel` / `ctx.route` | 在侧栏增加页面 |
| `context` | `ctx.context.provide` | 每次对话往提示词里加内容 |
| `hooks` | `ctx.extension` 里 `pi.on(...)` | 拦截或修改 AI 的工具调用 / 请求 |
| `files` | import `node:fs`、`fs/promises` | 读写本机文件 |
| `process` | import `node:child_process` | 运行本机程序 |
| `network` | import `http`/`https`/`net`/`tls`/`dgram`，或用 `fetch` / `WebSocket` | 联网，访问：{hosts 列表，没写死的显示「任意网址」} |
| `system` | import `os`、`worker_threads`、`vm`、`module` | 读取系统信息 / 开后台线程 / 动态执行代码 |

`ctx.dataDir`（插件自己的数据文件夹）不算权限，所有插件都有。

## 静态分析

在 Center 上传时跑一遍，客户端安装时再独立跑一遍（不信任服务端结果）。是同一个纯函数，放在 `packages/protocol`（或新建 `packages/plugin-analysis`），两边共用。

输出一份报告：

- **注册了什么**：工具名、命令名、面板、上下文段落，从源码里的调用解析出来。
- **用到的能力**：按上表从 import 和全局调用推出来。
- **连接的网址**：源码里出现的字面量 URL / 主机名。
- **需要注意的写法**，分两级：
  - **拦截**（不能上架）：分析出的能力超出申报；源码里有密钥或个人信息（沿用 `scan.ts` 的 `SECRETS`）；`import()` 或 `require` 的目标不是字面量；`eval`、`new Function`。
  - **提示**（可以上架，管理员重点看，用户在报告里看到黄色标记）：读取 `process.env`、`~/.ssh`、`.env`、Bambao 自己的配置目录；单行超过 1000 字符或大段 base64 / 十六进制（像混淆过）；`child_process` 的命令是拼接出来的；下载后执行。
- **AI 摘要**（可选，不影响是否上架）：Center 用自己的模型读一遍代码，写三五句「这个插件会做什么、有什么值得注意」。每个版本只生成一次，缓存。生成失败就不显示。

分析是为了让审核和用户心里有数，**不是安全边界**；人工审核才是上架的门槛。

## 数据模型（Center）

照搬 bot 市场的结构：

```
market_plugins             一个插件在市场里的身份
  id, name (unique), author_id, status (pending|listed|hidden|rejected|revoked)
  category, icon, latest, installs, created_at, updated_at

market_plugin_versions     每个版本一份，不可改
  plugin_id, version         pk
  bundle        jsonb        整个包
  sha256        text
  manifest      jsonb        冗余一份，列表页不用读整个包
  analysis      jsonb        服务端分析报告
  ai_summary    text null
  note          text         这次改了什么
  status        pending | listed | rejected | revoked
  reject_note   text null
  created_at

market_plugin_installs     安装记录，计数去重 (user_id, plugin_id)
market_plugin_reports      举报，同 market_reports
```

## 接口（Center）

用户端：

- `GET /api/v1/plugins?q=&category=&cursor=`：列表（只返回 listed 的最新版本摘要）
- `GET /api/v1/plugins/:name`：详情，含 manifest、分析报告、AI 摘要、版本历史
- `GET /api/v1/plugins/:name/versions/:version/bundle`：下载包
- `POST /api/v1/plugins`：发布新插件（需登录，进 pending）
- `POST /api/v1/plugins/:name/versions`：发布新版本（只有作者）
- `GET /api/v1/plugins/mine`：我发布的，含状态和驳回原因
- `POST /api/v1/plugins/:name/installs`：记一次安装（计数用，失败不影响安装）
- `POST /api/v1/plugins/check`：客户端把已装的 `{name, version, sha256}` 列表发上来，返回可更新的版本和已撤回的版本
- `POST /api/v1/plugins/:name/report`：举报

管理端：待审核列表（带文件树、源码、分析报告）、通过 / 驳回（填原因）、隐藏、撤回某个版本、处理举报，全部走现有 `audit()`。

## 客户端

### 页面

「Bambao 插件」页分三个标签：

- **已安装**：现在的列表。市场装的插件多显示版本号和「有更新」；本地插件多一个「发布到市场」按钮。
- **市场**：搜索框、分类标签、插件卡片（图标、名字、作者、安装数、一句简介、主要能力图标）。点开是详情页：简介、权限清单、分析报告、AI 摘要、版本记录、安装按钮。
- **我发布的**：每个插件的状态（审核中 / 已上架 / 已驳回 + 原因 / 已撤回），可发新版本。

「PI 插件市场」保持独立不动，两个页面的副标题已经说明了区别。

### 安装

1. 下载包，本地算 SHA-256，和详情里的不一致就停下报错。
2. 本地重新跑静态分析，结果和服务端报告的能力不一致也停下报错。
3. 弹出确认框：权限清单（大白话）、联网的网址、黄色提示项、「插件以和应用相同的权限运行，目前没有沙箱限制」这句提醒。
4. 确认后调用 `PluginHost.install`，热加载，失败自动回滚。
5. 记到 `plugin-data/market/installed.json`：`{ name, version, sha256, permissions, installedAt }`，再告诉 Center 计一次安装。

### 更新

- 启动时和之后每天调一次 `check`，有新版本就在「已安装」上标出来，不自动更新。
- 新版本多要了权限时，确认框只突出新增的那几项。
- 本地文件被改过（磁盘上的哈希和记录不一致）时，标「本地已修改」，更新前提醒会覆盖。

### 撤回

`check` 返回某个已装版本被撤回时：立刻停用这个插件，弹通知说明原因，用户可以选择卸载或（明知风险）重新启用。这是没有沙箱时最重要的兜底。

### 发布

在「已安装」里点本地插件的「发布到市场」：

1. 读出插件文件夹的全部文件，组成包。
2. 填写：显示名、简介、分类、图标、版本号、这次改了什么、许可证。权限由分析结果自动填好，作者只能确认，不能少报。
3. 当场跑分析，把报告给作者看；有「拦截」项就不让提交，并指出是哪个文件哪一行。
4. 需要 Center 登录；提交后进「我发布的」，状态为审核中。

## 出错时

- 下载失败、哈希不对、分析对不上：停在安装前，说明原因，不写任何文件。
- 安装后加载失败：`PluginHost.install` 已有回滚，界面显示加载错误。
- Center 连不上：市场和我发布的标签显示离线提示；已安装的插件照常运行，只是查不了更新和撤回。
- 名字被占用 / 版本号没递增：发布时直接报错。

## 测试

- 静态分析：每种能力的判定、每条拦截 / 提示规则、规范化哈希的稳定性，用小段源码做单元测试。
- Center：发布、版本递增、拦截项拒收、审核状态流转、`check` 返回更新和撤回、权限（只有作者能发版本），沿用 `market.test.ts` 的写法。
- 客户端：哈希不一致拒装、能力不一致拒装、撤回后自动停用、权限新增的差异计算。
- 端到端：发布一个示例插件 → 管理端通过 → 另一账号安装 → 发新版本 → 更新 → 撤回 → 自动停用。

## 不做（这一版）

- 付费插件、评分评论（先只有安装数和举报）。
- 插件依赖其他插件或 npm 包。
- 自带 web 界面组件（侧栏页面仍然只能用 `ctx.panel` 的路由页）。
- 强制的权限沙箱（见范围拆分第 3 块）。
- 内置插件上架（见范围拆分第 2 块）。
