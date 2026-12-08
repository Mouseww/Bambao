// Copy for the LinuxDo post, one entry per image. Rendered by render.mjs.
export const cards = [
	{
		name: "cover",
		blocks: [
			{ html: `<div class="brand"><img src="{logo}">Bambao</div>` },
			{ html: `<div class="tag">熊猫一天吃十几个小时竹子，这只只吃 token。</div>` },
			{ html: `<h1>出门用手机管电脑里的 Agent；<br>没带电脑，手机自己也能跑</h1>` },
			{ html: `<div class="sub">开源 · 可自托管的个人 AI Agent · 基于 PI · 原名 Prometheus</div>` },
			{ img: "hero.png" },
		],
	},
	{
		name: "intro",
		kicker: "先说它现在是什么",
		title: "交代一句，它去做完",
		blocks: [
			{ lead: "佬友们好，又来更新了。上次发帖时项目刚从 Prometheus 改名叫 Bambao，之后主要在做一件事：让它从一个写代码的工作台，变成一个长期跟着你的个人 Agent。" },
			{ p: "一句话版本：你交代一句，它自己去项目里读代码、跑命令、改文件，写之前先问你。人在电脑前、在外面拿着手机、或者在聊天软件里，都能接着管。" },
			{ p: "这次重点讲三个新东西：" },
			{ ol: ["<b>手机扫码连上家里的电脑</b>，在外面接着派活、点确认", "<b>安卓手机自己跑 Agent</b>，不用电脑，PI 生态里是第一个", "<b>一群 bot 分工干活</b>，写手出稿、评审挑刺、主持人汇总"] },
			{ p: "个人助理、IM 机器人、换 Agent、共享给同事这些，放在后面简单过一遍。" },
		],
	},
	{
		name: "phone-connect",
		kicker: "新功能",
		title: "手机扫码，连上家里的电脑",
		blocks: [
			{ p: "以前想在外面看一眼任务进度，得自己折腾内网穿透。现在电脑上点两下就行：" },
			{ ol: ["电脑上打开 <b>设置 → 网络访问</b>，设个登录密码，打开局域网访问，页面上出现二维码", "手机打开 Bambao，在连接页点「扫码」，输入密码，连上"] },
			{ img: "phone-connect.png", cap: "左：电脑上的网络访问设置　右：手机上派的活跑完了" },
			{ ul: [
				"<b>Agent 还在电脑上跑</b>：代码、文件、模型 key 都不出电脑，手机只是多了一块屏幕",
				"派活、看进度、点「允许」确认写文件和执行命令，都能在手机上做；回到电脑前，会话还在原处",
				"不在同一个 Wi-Fi？同一页一键开公网地址（Cloudflare 临时隧道），不用域名、反代和 DDNS",
				"每轮跑完发系统通知；局域网和公网都要密码，输错会限速，「登出所有设备」立刻全部踢掉",
				"iPhone 没有 App，用相机扫码，在浏览器里打开网页版一样能用",
			] },
		],
	},
	{
		name: "phone-local",
		kicker: "新功能",
		title: "没带电脑？手机自己把 Agent 跑起来",
		badge: "PI 生态首创",
		blocks: [
			{ lead: "这是这次最想说的一个。安卓 APK 启动时选「本机模式」，Node、Bambao 服务端、PI Agent 全都打包在安装包里，第一次启动解压到应用私有目录，之后就是一个完整的 Agent，不连任何电脑。" },
			{ p: "手机里自带这些命令行工具：" },
			{ chips: ["node", "npm", "npx", "git", "bash", "rg"] },
			{ ul: [
				"工具来自 Termux，版本固定。Agent 在手机上照样<b>读代码、改文件、跑命令、提交 git</b>",
				"<b>内置浏览器也能带上</b>：在浏览器面板点一下，Chromium 装进应用自带的 Linux 环境（约 125 MB），Agent 能在手机上打开网页、点按、填表",
				"模型网关、个人助理、群聊、流程编排、IM 机器人都能用，和电脑版是同一套",
				"对话、文件和密钥只在手机上",
			] },
			{ note: "目前的限制：知识库的向量检索在安卓上用不了；浏览器组件要另外下载一百多 MB，在手机里跑也比电脑慢。" },
		],
	},
	{
		name: "groups",
		kicker: "新功能",
		title: "群聊：一群 bot 分工干活",
		blocks: [
			{ img: "groups.png" },
			{ ul: [
				"你说一句，主持人先回，再 @ 合适的成员接手；也可以切成圆桌模式，每人轮流发言",
				"bot 之间互相 @：写手出稿后 @ 评审，评审挑完问题再 @ 回写手。每轮有发言上限，不会停不下来",
				"内置主持人、写手、评审、研究员、画师、导演，名字、头像、人设、模型都能改，也能自己建",
				"群里的产物落在同一个共享文件夹，谁写的都能接着改",
			] },
		],
	},
	{
		name: "assistant",
		kicker: "顺便过一遍",
		title: "个人助理，在 Telegram、飞书里也能找它",
		blocks: [
			{ img: "assistant-delegate.png" },
			{ ul: [
				"个人空间里一条长期对话，有自己的笔记和性格设定，不用每次重新交代背景",
				"要动代码时，它把任务派到对应项目里另起一次运行，做完带着报告回来；派出去的权限不会高于当前对话",
				"运行中卡住了，问题会回到助理对话里，首页显示「等你回答」，答完接着干",
				"每天定时翻一遍笔记和进行中的任务，出一份简报",
			] },
			{ img: "im-bots.png" },
			{ ul: [
				"Telegram、飞书、QQ、企业微信四个平台的机器人，消息直达个人助理，回复发回原聊天窗口",
				"只有白名单里的人能用；聊天软件进来的消息一律只读运行，并且限速",
				"Telegram 和 QQ 由 Bambao 主动连平台，家里的电脑没有公网也能用",
			] },
		],
	},
	{
		name: "coding",
		kicker: "顺便过一遍",
		title: "写代码：换 Agent 不换会话，动手前先问你",
		blocks: [
			{ img: "agent-switch.png" },
			{ ul: [
				"PI、Claude Code、Codex、OpenCode、Qwen Code，以及支持 ACP 的 Agent 共用一套界面、工具和权限；中途换，前面的记录会带过去",
				"<b>订阅直接登录</b>：Claude Pro/Max、ChatGPT / Codex、GitHub Copilot 等用厂商自己的 OAuth 登录，不用贴 API Key",
				"<b>Worktree 模式</b>：每个对话在自己的检出里改，不动项目目录，改完逐文件审阅，一键合并回主分支",
			] },
			{ img: "permission-veil.png" },
			{ ul: [
				"写文件、执行命令前把完整内容摆出来，点了允许才执行；嫌烦可以按命令「始终允许」",
				"<b>隐私面罩</b>：连接串、手机号、各种 key 在出网前换成化名，回答回来再换回；脱敏失败直接拦截",
			] },
		],
	},
	{
		name: "team",
		kicker: "顺便过一遍",
		title: "拉同事进来一起看",
		blocks: [
			{ img: "team-share.png" },
			{ ul: [
				"<b>不用账号，不用服务器</b>：在工作区或会话的菜单里点「分享」，生成一份凭据发给同事，对方粘贴进自己的 Bambao 就能接入；Agent 和文件都还在你的电脑上",
				"旁观、对话、操作三级权限；改级别、暂停、撤销立即生效，连对方已经打开的连接也一起断开",
				"不想一直开着电脑，就导出会话快照发过去，对方带着完整上下文接着做",
			] },
		],
	},
	{
		name: "start",
		kicker: "怎么用",
		title: "下载就能用",
		blocks: [
			{ ul: [
				"GitHub Releases 里有 Windows / macOS / Linux 安装包和安卓 APK",
				"首次启动到「设置 → AI 网关」选一个预设填上 key，或者直接用订阅登录",
				"也可以从源码跑，或者用 Docker 部署到自己的服务器",
			] },
			{ pre: `git clone https://github.com/Mouseww/Bambao.git\ncd Bambao\npnpm install\npnpm dev:desktop   <i># 也可以 pnpm tui，或者起 Web 服务端</i>` },
			{ html: `<p class="link">github.com/Mouseww/Bambao</p><p style="font-size:26px;color:#58625c">协议 AGPL-3.0</p>` },
			{ html: `<h2 style="margin-top:40px">最后</h2>` },
			{ p: "项目还在快速迭代，坑肯定有。欢迎佬友们试用、提 issue、拍砖；想要什么功能直接在帖子里说，我会认真看。觉得有用的话，给个 Star 就是对我最大的鼓励。" },
			{ p: "感谢 LINUX DO，之前很多反馈都来自这里。" },
			{ html: `<div class="foot">本帖文字按社区规定以图片形式发布</div>` },
		],
	},
];
