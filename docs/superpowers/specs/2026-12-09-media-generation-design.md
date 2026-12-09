# 图片与视频生成:设计

2026-12-09。借鉴 Buddy 的图片/视频生成,但按 Bambao 的方式做:用户自己配置任意厂商的网关,以后 Bambao 平台也作为其中一个提供方接入。

## 1. 目标与不做什么

- 对话里的 Agent 能生图、改图(图生图)、生视频(文生视频、图生视频)。
- 市面上主流的生图/视频网关都能接,用户自己填地址、密钥、模型;不靠我们逐家发版适配。
- Bambao 平台之后提供自己的网关,走同一套机制,不开特例。
- 不做:图片编辑器、视频剪辑(已有 make-video 技能)、本地模型推理。

## 2. 为什么不复用聊天网关

聊天网关(`GatewayConfig`)描述的是 LLM 的四种协议,模型列表里是对话模型。生图/视频的协议差异大,而且多数是**异步任务**(提交、轮询、取结果)。所以单独加一类配置 `MediaProvider`,放在设置的"AI 网关"页里另开一个分组,不混进聊天模型列表。

```ts
interface MediaProvider {
  id: string; name: string;
  protocol: MediaProtocol;        // 见 §3
  baseUrl: string;
  auth: GatewayAuth;              // 复用: bearer / header / query 等
  apiKey?: string;                // 只写,返回给客户端时打码
  headers?: Record<string,string>;
  models: MediaModel[];
  enabled?: boolean;
  readOnly?: boolean;             // Bambao 自带的那个
}
interface MediaModel {
  id: string; name: string;
  kind: "image" | "video";
  // 能力,决定工具参数的校验和界面的选项
  caps: { edit?: boolean; imageToVideo?: boolean; sizes?: string[]; aspectRatios?: string[];
          durations?: number[]; maxImages?: number; audio?: boolean };
  /** 一次调用的估价,厂商给不出就留空;用于确认和额度。 */
  price?: { unit: "image" | "second"; amount: number; currency: string };
}
```

## 3. 协议适配器

一个适配器就是对一种线上协议的翻译,接口统一:

```ts
interface MediaAdapter {
  protocol: MediaProtocol;
  submit(req: MediaRequest, p: Resolved): Promise<Submitted>;   // 同步厂商直接返回结果
  poll?(taskId: string, p: Resolved): Promise<TaskState>;       // 异步厂商
  cancel?(taskId: string, p: Resolved): Promise<void>;
}
type Submitted = { done: MediaAsset[] } | { taskId: string };
type TaskState = { status: "queued"|"running" } | { status: "done"; assets: MediaAsset[] } | { status: "failed"; reason: string };
```

第一批内置(按覆盖面排序):

| 协议 | 覆盖 | 形态 |
| --- | --- | --- |
| `openai-images` | OpenAI gpt-image / DALL-E,以及所有兼容 `/v1/images/generations` 的中转站和网关 | 同步 |
| `openai-videos` | OpenAI Sora 的 `/v1/videos`,及兼容者 | 异步 |
| `gemini` | Google 的 Imagen、Gemini 图像模型(generateContent)、Veo(predictLongRunning) | 图同步,视频异步 |
| `fal` | fal.ai 队列接口,托管了 Flux、Kling、Hailuo、Wan 等大量模型 | 异步 |
| `replicate` | Replicate predictions | 异步 |
| `dashscope` | 阿里百炼 万相(图、视频) | 异步 |
| `ark` | 火山方舟 Seedream、Seedance | 图同步,视频异步 |
| `kling` | 可灵官方 | 异步 |
| `minimax` | MiniMax 海螺(图、视频) | 异步 |
| `zhipu` | 智谱 CogView、CogVideoX | 图同步,视频异步 |
| `stability` | Stability AI | 同步 |
| `bfl` | Black Forest Labs Flux | 异步 |
| `runway` / `luma` | Runway、Luma | 异步 |
| `custom` | 用户自己描述任意 HTTP 接口(见 §4) | 同步或异步 |

一次只做前两三个就能跑通全链路;其余每个适配器是一个小文件加一组对着假服务器的测试,可以持续补。适配器按名字注册,插件(第三方)也能注册自己的协议。

## 4. 自定义协议(`custom`)

市面上的接口太多,总有没覆盖的。`custom` 让用户用一份 JSON 描述,不写代码:

```jsonc
{
  "submit": { "method": "POST", "path": "/v1/generate",
              "body": { "model": "{{model}}", "prompt": "{{prompt}}", "size": "{{size}}", "n": "{{count}}" },
              "result": { "images": "$.data[*].url" }          // 同步:直接取结果
              // 异步则: "taskId": "$.id"
            },
  "poll":   { "method": "GET", "path": "/v1/tasks/{{taskId}}",
              "status": "$.status", "done": ["succeeded"], "failed": ["failed"],
              "result": { "videos": "$.output.video_url" }, "error": "$.message", "intervalSec": 5 }
}
```

模板变量只有:`model prompt size aspectRatio count duration image(参考图) taskId`。取值用受限的 JSONPath(`$.a.b[0]`、`[*]`),不执行任何表达式,避免配置变成代码执行。

## 5. 给 Agent 的工具

两个生成工具,一个查询工具,都由新插件 `media` 注册:

- `generate_image { prompt, model?, size?, aspectRatio?, count?, images? }`:`images` 是参考图路径,有则走图生图/编辑。同步等待(上限 2 分钟);厂商是异步的也在内部轮询到完成。返回图片内容(模型能直接看到)加保存路径。
- `generate_video { prompt, model?, duration?, aspectRatio?, image? }`:提交任务,**最多等 90 秒**;没好就返回"任务 `job_xxx` 仍在进行",Agent 告诉用户即可,不要空转。
- `media_job { id }`:查进度、取结果。任务完成时界面推送通知,不要求 Agent 一直轮询。

不指定 `model` 时用设置里的默认图片/视频模型。没配置任何提供方时,工具返回明确指引("设置 → AI 网关 → 图片与视频"),并给 Bambao 登录入口(平台提供后)。

## 6. 任务、存储与成本

- 任务持久化在插件数据目录的 `jobs.json`(id、提供方、模型、提示词、状态、taskId、产物路径、估价)。应用重启后未完成的任务继续轮询;超过 30 分钟仍未完成标为失败。
- 产物保存到对话所在工作区的 `generated/` 下,文件名 `<时间>-<提示词摘要>.<扩展名>`;厂商返回的是临时 URL 时立刻下载保存,不依赖链接有效期。
- **成本护栏**:
  - 视频调用默认每次都要用户确认(显示模型、时长、估价),可在设置里对某个模型改为"不再询问"。图片默认不确认。
  - 设置里可填"每日上限"(次数或金额,估价已知时按金额)。超出则工具拒绝并说明原因。
  - 无人值守的运行(自动化)里一律不允许视频生成,图片受每日上限约束。
- 失败要说清原因(额度、内容审核、参数不支持),并保留任务记录,不静默重试计费接口。

## 7. 界面

- 设置 → AI 网关页里加"图片与视频"分组:提供方列表、添加(选协议后自动填好常见地址和模型模板)、测试连接、默认图片模型/默认视频模型、每日上限。
- 对话里生成的图片/视频以卡片展示(预览、下载、在文件夹中显示);进行中的视频显示进度条和取消。
- 沿用现有的 ink/ember 样式和 `ui.tsx` 组件,先出 mockup 再实现(之前约定的流程)。

## 8. Bambao 平台作为提供方

平台上线后,登录 Bambao 时和聊天网关一样自动注册一个 `readOnly` 的 `MediaProvider`(协议用我们自己定的统一形态,一般复用 `openai-images` / `openai-videos` 加任务扩展字段即可),模型列表和价格由 `center` 下发。因为走同一套适配器和护栏,不需要任何特例;未登录时按 §5 引导登录。

## 9. 与代理(runtime)的关系

工具放在 host 层的插件里,所以 pi、claude-code、codex 等各 runtime 都能用,方式和 `todo_write` 一样。这一点要和用户画像的信号一样做跨 runtime 验证。

## 10. 分期

1. **核心**:类型、配置存储和 RPC、`openai-images` 适配器、`generate_image`、产物保存、护栏骨架。
2. **异步与视频**:任务存储与轮询、`generate_video`/`media_job`、`openai-videos`、`gemini`(含 Veo)、`fal`。
3. **界面**:设置页分组、对话卡片、确认弹窗(先 mockup)。
4. **扩展适配器**:`custom`、dashscope、ark、kling、minimax、zhipu、replicate、stability、bfl、runway、luma。
5. **Bambao 平台提供方**:等平台接口定了再接。

## 11. 待确认

- 视频确认默认开启,是否合适(我的建议是合适,因为一次几元到几十元)。
- 产物放工作区 `generated/` 还是统一放用户目录,我倾向前者,和 Office 文件一致。
