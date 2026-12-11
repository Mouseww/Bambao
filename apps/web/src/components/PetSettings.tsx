import { PawPrint, ShieldCheck, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { defineMessages, useT } from "../lib/i18n.ts";
import { PET_PLUGIN } from "../lib/petLive.ts";
import { saveHidden, usePetHidden } from "../lib/petPrefs.ts";
import { pluginActive, pluginCall, toast, useStore } from "../lib/store.ts";
import { Badge, Button, Empty, Input, PageHeader, Select } from "./ui.tsx";
import { listVoices, speak } from "../lib/petVoice.ts";
import { Row, Section, Segmented, Toggle } from "./SettingsView.tsx";
import { LocalEngine } from "./VoiceSettings.tsx";

const M = defineMessages({
	zh: {
		title: "八宝",
		subtitle: "桌面上的熊猫少女：看着你的 Agent，认识你，也替你照看这台电脑",
		off: "桌宠插件已停用。到「Bambao 插件」里重新启用后即可使用",
		look: "桌面形象",
		show: "显示八宝",
		showHint: "关掉后她从桌面上消失，提醒和管家功能照常工作。也可以在她的右键菜单里选「隐藏八宝」",
		steward: "管家模式",
		jarvis: "让八宝照看这台电脑",
		jarvisHint: "查看状态、找进程、开程序、清理、截屏、锁屏等。改动类操作按下面的授权级别处理",
		autonomy: "授权级别",
		autonomyHint: "硬性禁区（格式化、删系统目录、下载后直接执行等）在任何级别下都会被拒绝",
		ask: "每次都问",
		trusted: "日常自己办",
		full: "全权托管",
		askHint: "每个会改动电脑的操作都要你点允许；只读的查看不用问",
		trustedHint: "打开程序、写剪贴板、截屏等日常操作自己办；删除、结束进程、关机仍要你确认",
		fullHint: "除硬性禁区外都自己办，每一步仍会记录。只在你完全放心时使用",
		patrol: "后台巡检",
		patrolHint: "定时查看磁盘、内存、CPU、电量；出问题时八宝会自己开口提醒",
		every: "巡检间隔（分钟）",
		observe: "常驻观察",
		observeHint: "默认关闭。开启后，八宝会隔一段时间在后台看一眼你的屏幕，了解你平时怎么工作（只记长期习惯，不记密码、聊天和文档内容）。截图会发给当前模型；你在对话或任务运行时不会观察",
		observeEvery: "观察间隔（分钟）",
		observeModel: "观察用模型",
		observeModelHint: "选一个更便宜、支持看图的模型来做观察，降低成本。观察对话不会出现在侧栏",
		observeModelDefault: "跟随默认模型",
		notify: "同时弹系统通知",
		dialog: "需要确认时弹系统对话框",
		dialogHint: "即使桌宠被挡住，也能收到确认请求（仅 Windows）。不回答 2 分钟后按拒绝处理",
		now: "此刻的设备",
		check: "立即巡检",
		checking: "检查中…",
		alerts: "最近的提醒",
		noAlerts: "最近没有提醒",
		clear: "清空",
		audit: "操作记录",
		noAudit: "八宝还没有动过你的电脑",
		basic: "基本",
		petName: "她的名字",
		userName: "怎么称呼你",
		userNameHint: "留空则不特别称呼",
		bubbles: "气泡说话",
		bubblesHint: "完成、出错、打招呼时在桌宠旁边说一句",
		night: "熬夜提醒",
		inject: "把对你的了解告诉 Agent",
		injectHint: "只带上“确定”的部分，让 Agent 按你的习惯做事",
		askAccess: "桌宠提问的权限",
		readonly: "只看不改",
		edits: "可以改文件",
		askAccessHint: "双击桌宠提问时，她办事能做到什么程度",
		profile: "她眼中的你",
		profileHint: "只来自你自己说的话和行为；看起来像密码的内容不会记录",
		add: "告诉她一件事",
		addPlaceholder: "例如：我习惯先看方案再动手",
		confirm: "确认",
		sure: "确定",
		guess: "推测",
		empty: "还没有认识你，多聊几句就会有",
		reset: "清空全部认识",
		resetDone: "已清空",
		saved: "已保存",
		howTo: "双击桌宠打开提问框；右键切换勿扰；滚轮切换大小。",
		voiceTitle: "声音与主动性",
		proactive: "主动建议",
		proactiveHint: "发现你连续出错、同一个问题反复问时，八宝会主动给一条建议。开着「常驻观察」时，你停在同一处没进展她也会开口。每条建议会用一次模型",
		proactiveEvery: "两次建议至少隔（分钟）",
		tts: "朗读",
		ttsOff: "关闭",
		ttsSystem: "系统/Edge 语音",
		ttsApi: "第三方 API",
		ttsEdge: "Edge 在线语音",
		ttsOffHint: "八宝不出声，只显示气泡",
		ttsEdgeHint: "直连 Edge 的在线自然语音，不需要密钥和网关。这是非官方接口，微软改过校验后可能被拒绝（403），失败时自动退回系统语音。要读的文字会发送到微软的语音服务。想要稳定的好音质，请用「本地离线」",
		ttsLocal: "本地离线",
		ttsLocalHint: "在本机用神经网络语音（MeloTTS）朗读，中英文混读，不联网、不要密钥，文字不出本机。首次需下载约 160 MB；一次最多读约 400 字，更长的会截断",
		ttsLocalInstall: "安装本地语音合成",
		ttsLocalReady: "本地语音合成已就绪，可以点「试听」",
		ttsFallback: "所选语音用不了，已改用系统语音：",
		edgeVoice: "Edge 音色",
		edgeVoiceAuto: "自动（按文字语言选）",
		ttsSystemHint: "用本机的语音。在 Windows 上装有 Edge 在线自然语音时优先用它（如 Xiaoxiao Online (Natural)）",
		ttsApiHint: "用网关的语音合成接口（OpenAI 兼容的 /audio/speech）。失败时自动退回系统语音。要读的文字会发送到该网关",
		ttsVoice: "系统语音",
		ttsVoiceAuto: "自动（优先自然语音）",
		ttsTest: "试听",
		ttsTestLine: "我是八宝，听得到吗？",
		apiGateway: "网关",
		apiPick: "选择网关",
		apiModel: "合成模型",
		apiVoice: "音色",
		apiSpeed: "语速",
		apiSave: "保存语音接口",
		wake: "语音唤醒",
		wakeHint: "默认关闭。开启后桌宠会一直用麦克风听，只在检测到有人说话时，把那一小段录音发到识别网关；说「八宝，……」即可提问。别人的说话声、视频里的人声也会被送去识别，会产生用量。她自己朗读时不收听",
		wakeWord: "唤醒词",
		wakeWordHint: "留空则用她的名字。识别可能把名字听成近音字，常见的几种已兼容",
		asrNote: "语音识别用的是「语音输入」页里选的网关和模型；没配置时唤醒不会工作。",
	},
	en: {
		title: "Bambao pet",
		subtitle: "The panda girl on your desktop: she follows your agent, gets to know you, and looks after this computer",
		off: "The pet plugin is switched off. Re-enable it under Bambao Plugins",
		look: "On the desktop",
		show: "Show her",
		showHint: "Off, she leaves the desktop while reminders and the steward keep working. You can also pick \"Hide her\" in her right-click menu",
		steward: "Device steward",
		jarvis: "Let her look after this computer",
		jarvisHint: "Check status, find processes, open programs, clean up, take screenshots, lock the screen. Changes follow the authority level below",
		autonomy: "Authority level",
		autonomyHint: "Hard limits (formatting, deleting system folders, download-and-run) are refused at every level",
		ask: "Ask every time",
		trusted: "Routine on her own",
		full: "Full trust",
		askHint: "Every action that changes the computer needs your OK; read-only looking does not",
		trustedHint: "Opening programs, clipboard, screenshots and the like she does herself; deleting, ending processes and shutdown still ask",
		fullHint: "Everything except the hard limits, each step still logged. Use only if you fully trust it",
		patrol: "Background patrol",
		patrolHint: "Checks disk, memory, CPU and battery on a timer and speaks up when something is wrong",
		every: "Patrol interval (minutes)",
		observe: "Always-on observation",
		observeHint: "Off by default. When on, she glances at your screen in the background now and then to learn how you work (lasting habits only, never passwords, chats or document text). Screenshots go to the current model; she does not look while you are chatting or a task is running",
		observeEvery: "Observation interval (minutes)",
		observeModel: "Observation model",
		observeModelHint: "Pick a cheaper model that can read images to keep the cost down. Observation chats stay out of the sidebar",
		observeModelDefault: "Follow the default model",
		notify: "Also show a system notification",
		dialog: "Show a system dialog when approval is needed",
		dialogHint: "You still get the request if the pet is covered (Windows only). No answer in 2 minutes counts as no",
		now: "This device right now",
		check: "Check now",
		checking: "Checking…",
		alerts: "Recent alerts",
		noAlerts: "No alerts lately",
		clear: "Clear",
		audit: "Action log",
		noAudit: "She has not touched your computer yet",
		basic: "General",
		petName: "Her name",
		userName: "What to call you",
		userNameHint: "Leave empty for no special form of address",
		bubbles: "Speech bubbles",
		bubblesHint: "A line beside her when something finishes, fails, or at hello",
		night: "Late-night reminder",
		inject: "Tell the agent what she knows about you",
		injectHint: "Only what is confirmed, so the agent works the way you like",
		askAccess: "What the ask box may do",
		readonly: "Read only",
		edits: "May edit files",
		askAccessHint: "When you double-click her and ask something, how far she may go",
		profile: "What she knows about you",
		profileHint: "Only from what you say and do; anything that looks like a password is never stored",
		add: "Tell her something",
		addPlaceholder: "e.g. I like to see the plan before any change",
		confirm: "Confirm",
		sure: "Sure",
		guess: "Guess",
		empty: "She does not know you yet. A few chats and this fills up",
		reset: "Forget everything",
		resetDone: "Cleared",
		saved: "Saved",
		howTo: "Double-click her for the ask box; right-click toggles do-not-disturb; scroll to resize.",
		voiceTitle: "Voice and initiative",
		proactive: "Proactive suggestions",
		proactiveHint: "When you hit repeated errors or keep asking the same thing, she offers one idea. With always-on observation she also speaks up when you stay stuck on the same screen. Each suggestion uses one model call",
		proactiveEvery: "At least this many minutes between suggestions",
		tts: "Read aloud",
		ttsOff: "Off",
		ttsSystem: "System / Edge voice",
		ttsApi: "Third-party API",
		ttsEdge: "Edge online voice",
		ttsLocal: "Local, offline",
		ttsLocalHint: "Reads aloud on this machine with a neural voice (MeloTTS): Chinese and English mixed, no internet, no key, and the text never leaves it. About 160 MB to download once; up to about 400 characters per line, longer text is cut",
		ttsLocalInstall: "Install local speech synthesis",
		ttsLocalReady: "Local speech synthesis is ready; try Listen",
		ttsFallback: "The chosen voice isn't available, so the system voice was used: ",
		ttsOffHint: "She stays silent and only shows bubbles",
		ttsEdgeHint: "Connects straight to Edge's online natural voices: no key or gateway. It is an unofficial endpoint, and Microsoft has changed its checks so it may be refused (403); it falls back to the system voice on failure. The text to read is sent to Microsoft's speech service. For stable, good quality use Local, offline",
		edgeVoice: "Edge voice",
		edgeVoiceAuto: "Automatic (by language of the text)",
		ttsSystemHint: "Uses this computer's voices. On Windows she prefers Edge's online natural voices when installed (e.g. Xiaoxiao Online (Natural))",
		ttsApiHint: "Uses a gateway's speech API (OpenAI-compatible /audio/speech). Falls back to the system voice on failure. The text to read is sent to that gateway",
		ttsVoice: "System voice",
		ttsVoiceAuto: "Automatic (natural voices first)",
		ttsTest: "Try it",
		ttsTestLine: "I'm Bambao. Can you hear me?",
		apiGateway: "Gateway",
		apiPick: "Choose a gateway",
		apiModel: "Speech model",
		apiVoice: "Voice",
		apiSpeed: "Speed",
		apiSave: "Save speech API",
		wake: "Voice wake-up",
		wakeHint: "Off by default. When on, the pet listens through the microphone and sends only the short clips where someone is speaking to the recognition gateway; say \"Bambao, ...\" to ask something. Other people's voices and voices in videos are sent too, which uses quota. She does not listen while she is talking",
		wakeWord: "Wake word",
		wakeWordHint: "Empty uses her name. Recognisers may hear it as a similar sound; the common ones are accepted",
		asrNote: "Recognition uses the gateway and model chosen on the Voice input page; without it wake-up does nothing.",
	},
});

interface Settings {
	petName: string;
	userName: string;
	bubbles: boolean;
	nightReminder: boolean;
	inject: boolean;
	askAccess: "readonly" | "edits";
	jarvis: boolean;
	jarvisAutonomy: "ask" | "trusted" | "full";
	patrol: boolean;
	patrolMinutes: number;
	jarvisNotify: boolean;
	jarvisDialog: boolean;
	observe: boolean;
	observeMinutes: number;
	observeModel: string;
	proactive: boolean;
	proactiveMinutes: number;
	ttsMode: "off" | "system" | "api" | "edge" | "local";
	ttsVoice: string;
	wake: boolean;
	wakeWord: string;
}
interface TtsState {
	gatewayId: string;
	model: string;
	voice: string;
	speed: number;
	configured: boolean;
	edgeVoice: string;
	edgeRate: number;
	edgeVoices: { id: string; label: string; lang: string }[];
	/** The local speech runtimes are installed and active on the server. */
	localReady?: boolean;
}

/** The two runtimes local speech output is made of: the sherpa-onnx addon (shared with local recognition) and the voice model. */
const LOCAL_TTS_RUNTIMES = ["sherpa-onnx", "melo-tts"];
interface Trait {
	id: string;
	text: string;
	layer: string;
	source: string;
	eff: number;
}
interface View {
	alerts: { id: string; at: number; text: string }[];
	audit: { at: number; tool: string; level: string; summary: string; verdict: string }[];
	lastPatrol: number;
}

function VoiceSection({ s, set }: { s: Settings; set: (patch: Partial<Settings>) => Promise<void> }) {
	const t = useT(M);
	const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
	const [gateways, setGateways] = useState<{ id: string; name: string; format: string; enabled?: boolean }[]>([]);
	const [api, setApi] = useState({ gatewayId: "", model: "", voice: "", speed: 1 });
	const [edge, setEdge] = useState<{ voice: string; rate: number; voices: TtsState["edgeVoices"] }>({ voice: "", rate: 1, voices: [] });
	const [localReady, setLocalReady] = useState(false);
	const reloadLocalReady = useCallback(() => void pluginCall<TtsState>("voice", "tts.state").then((x) => x && setLocalReady(Boolean(x.localReady))), []);
	useEffect(() => {
		void listVoices().then(setVoices);
		const client = useStore.getState().client;
		void client?.rpc("gateway.list", {}).then((list) => setGateways(list.filter((g) => g.enabled !== false && g.format !== "anthropic-messages" && g.format !== "google-generative-ai")));
		void pluginCall<TtsState>("voice", "tts.state").then((x) => {
			if (!x) return;
			setApi({ gatewayId: x.gatewayId, model: x.model, voice: x.voice, speed: x.speed });
			setEdge({ voice: x.edgeVoice ?? "", rate: x.edgeRate ?? 1, voices: x.edgeVoices ?? [] });
			setLocalReady(Boolean(x.localReady));
		});
	}, []);
	// Chinese and English voices only, natural (Edge online) ones first
	const usable = voices
		.filter((v) => /^(zh|en)/i.test(v.lang))
		.sort((a, b) => Number(/natural|online/i.test(b.name)) - Number(/natural|online/i.test(a.name)));
	return (
		<Section title={t("voiceTitle")}>
			<Row label={t("proactive")} hint={t("proactiveHint")}>
				<Toggle checked={s.proactive} onChange={(proactive) => void set({ proactive })} />
			</Row>
			{s.proactive && (
				<Row label={t("proactiveEvery")}>
					<Input type="number" min={1} max={50} value={s.proactiveMinutes} onChange={(e) => void set({ proactiveMinutes: Number(e.target.value) })} className="w-24" />
				</Row>
			)}
			<Row label={t("tts")} hint={t(s.ttsMode === "api" ? "ttsApiHint" : s.ttsMode === "system" ? "ttsSystemHint" : s.ttsMode === "edge" ? "ttsEdgeHint" : s.ttsMode === "local" ? "ttsLocalHint" : "ttsOffHint")}>
				<Segmented
					value={s.ttsMode}
					options={[
						{ value: "off", label: t("ttsOff") },
						{ value: "local", label: t("ttsLocal") },
						{ value: "edge", label: t("ttsEdge") },
						{ value: "system", label: t("ttsSystem") },
						{ value: "api", label: t("ttsApi") },
					]}
					onChange={(ttsMode) => void set({ ttsMode })}
				/>
			</Row>
			{s.ttsMode === "local" && (
				<div className="px-4 py-2">
					<LocalEngine ready={localReady} onChange={reloadLocalReady} runtimes={LOCAL_TTS_RUNTIMES} labels={{ install: t("ttsLocalInstall"), ready: t("ttsLocalReady") }} />
				</div>
			)}
			{s.ttsMode === "edge" && (
				<>
					<Row label={t("edgeVoice")}>
						<Select
							value={edge.voice}
							onChange={(e) => {
								const voice = e.target.value;
								setEdge({ ...edge, voice });
								void pluginCall<TtsState>("voice", "tts.configure", { edgeVoice: voice });
							}}
							className="w-64"
						>
							<option value="">{t("edgeVoiceAuto")}</option>
							{edge.voices.map((v) => (
								<option key={v.id} value={v.id}>
									{v.label}
								</option>
							))}
						</Select>
					</Row>
					<Row label={t("apiSpeed")}>
						<Input type="number" step={0.1} min={0.5} max={2} value={edge.rate} onChange={(e) => setEdge({ ...edge, rate: Number(e.target.value) || 1 })} onBlur={() => void pluginCall<TtsState>("voice", "tts.configure", { edgeRate: edge.rate })} className="w-24" />
					</Row>
				</>
			)}
			{s.ttsMode === "system" && (
				<Row label={t("ttsVoice")}>
					<Select value={s.ttsVoice} onChange={(e) => void set({ ttsVoice: e.target.value })} className="w-64">
						<option value="">{t("ttsVoiceAuto")}</option>
						{usable.map((v) => (
							<option key={v.voiceURI} value={v.name}>
								{v.name} ({v.lang})
							</option>
						))}
					</Select>
				</Row>
			)}
			{s.ttsMode === "api" && (
				<>
					<Row label={t("apiGateway")}>
						<Select value={api.gatewayId} onChange={(e) => setApi({ ...api, gatewayId: e.target.value })} className="w-64">
							<option value="">{t("apiPick")}</option>
							{gateways.map((g) => (
								<option key={g.id} value={g.id}>
									{g.name}
								</option>
							))}
						</Select>
					</Row>
					<Row label={t("apiModel")}>
						<Input value={api.model} onChange={(e) => setApi({ ...api, model: e.target.value })} placeholder="tts-1" spellCheck={false} className="w-48 font-mono" />
					</Row>
					<Row label={t("apiVoice")}>
						<Input value={api.voice} onChange={(e) => setApi({ ...api, voice: e.target.value })} placeholder="alloy" spellCheck={false} className="w-48 font-mono" />
					</Row>
					<Row label={t("apiSpeed")}>
						<Input type="number" step={0.1} min={0.5} max={2} value={api.speed} onChange={(e) => setApi({ ...api, speed: Number(e.target.value) || 1 })} className="w-24" />
					</Row>
					<div className="px-4 py-2">
						<Button variant="outline" disabled={!api.gatewayId || !api.model.trim() || !api.voice.trim()} onClick={() => void pluginCall<TtsState>("voice", "tts.configure", api).then((r) => r && toast(t("saved")))}>
							{t("apiSave")}
						</Button>
					</div>
				</>
			)}
			{s.ttsMode !== "off" && (
				<div className="px-4 py-2">
					<Button variant="ghost" onClick={() => void speak(t("ttsTestLine"), { mode: s.ttsMode, voice: s.ttsVoice, client: useStore.getState().client ?? null, onFallback: (reason) => toast(`${t("ttsFallback")}${reason}`, "warning") })}>
						{t("ttsTest")}
					</Button>
				</div>
			)}
			<Row label={t("wake")} hint={t("wakeHint")}>
				<Toggle checked={s.wake} onChange={(wake) => void set({ wake })} />
			</Row>
			{s.wake && (
				<Row label={t("wakeWord")} hint={t("wakeWordHint")}>
					<Input defaultValue={s.wakeWord} key={`w${s.wakeWord}`} maxLength={16} placeholder={s.petName} className="w-40" onBlur={(e) => e.target.value !== s.wakeWord && void set({ wakeWord: e.target.value })} />
				</Row>
			)}
			<div className="px-4 py-3 text-xs text-ink-500">{t("asrNote")}</div>
		</Section>
	);
}

const call = <T,>(method: string, params: Record<string, unknown> = {}) => pluginCall<T>(PET_PLUGIN, method, params);
const time = (at: number) => new Date(at).toLocaleString(undefined, { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });

export function PetSettings() {
	const t = useT(M);
	const enabled = useStore((s) => pluginActive(s.plugins, PET_PLUGIN));
	const hidden = usePetHidden();
	const models = useStore((s) => s.models);
	const [s, setS] = useState<Settings | null>(null);
	const [view, setView] = useState<View | null>(null);
	const [traits, setTraits] = useState<{ traits: Trait[]; layers: Record<string, string> } | null>(null);
	const [report, setReport] = useState("");
	const [busy, setBusy] = useState(false);
	const [draft, setDraft] = useState("");

	const load = useCallback(async () => {
		const [st, v, p] = await Promise.all([call<Settings>("settings"), call<View>("jarvis.view"), call<{ traits: Trait[]; layers: Record<string, string> }>("profile")]);
		if (st) setS(st);
		if (v) setView(v);
		if (p) setTraits(p);
	}, []);
	useEffect(() => {
		if (enabled) void load();
	}, [enabled, load]);

	const set = async (patch: Partial<Settings>) => {
		setS((cur) => (cur ? { ...cur, ...patch } : cur));
		const next = await call<Settings>("settings.set", patch);
		if (next) setS(next);
	};
	const checkNow = async () => {
		setBusy(true);
		const r = await call<{ text: string; findings: string[] }>("jarvis.patrol");
		setBusy(false);
		if (r) setReport([r.findings.length ? r.findings.join("\n") : "", r.text].filter(Boolean).join("\n\n"));
		void load();
	};

	if (!enabled) {
		return (
			<div className="flex min-h-0 flex-1 flex-col">
				<PageHeader title={t("title")} subtitle={t("subtitle")} />
				<div className="p-4 @3xl:p-8">
					<Empty icon={<PawPrint className="size-5" />} title={t("off")} />
				</div>
			</div>
		);
	}
	const level = s?.jarvisAutonomy ?? "ask";
	const shown = !hidden;
	return (
		<div className="flex min-h-0 flex-1 flex-col">
			<PageHeader title={t("title")} subtitle={t("subtitle")} />
			<div className="min-h-0 flex-1 overflow-y-auto p-4 @3xl:p-8">
				<div className="max-w-2xl space-y-8">
					<Section title={t("look")}>
						<Row label={t("show")} hint={t("showHint")}>
							<Toggle checked={shown} onChange={(on) => saveHidden(!on)} />
						</Row>
					</Section>
					<Section title={t("steward")}>
						<Row label={t("jarvis")} hint={t("jarvisHint")}>
							<Toggle checked={s?.jarvis ?? true} disabled={!s} onChange={(jarvis) => void set({ jarvis })} />
						</Row>
						<Row label={t("autonomy")} hint={t(`${level}Hint`)}>
							<Segmented
								value={level}
								options={[
									{ value: "ask", label: t("ask") },
									{ value: "trusted", label: t("trusted") },
									{ value: "full", label: t("full") },
								]}
								onChange={(jarvisAutonomy) => void set({ jarvisAutonomy })}
							/>
						</Row>
						<div className="flex items-start gap-2 px-4 py-3 text-xs text-ink-500">
							<ShieldCheck className="mt-0.5 size-3.5 shrink-0" />
							{t("autonomyHint")}
						</div>
						<Row label={t("patrol")} hint={t("patrolHint")}>
							<Toggle checked={s?.patrol ?? true} disabled={!s} onChange={(patrol) => void set({ patrol })} />
						</Row>
						<Row label={t("every")}>
							<Input type="number" min={1} max={50} value={s?.patrolMinutes ?? 10} onChange={(e) => void set({ patrolMinutes: Number(e.target.value) })} className="w-24" />
						</Row>
						<Row label={t("notify")}>
							<Toggle checked={s?.jarvisNotify ?? true} disabled={!s} onChange={(jarvisNotify) => void set({ jarvisNotify })} />
						</Row>
						<Row label={t("dialog")} hint={t("dialogHint")}>
							<Toggle checked={s?.jarvisDialog ?? true} disabled={!s} onChange={(jarvisDialog) => void set({ jarvisDialog })} />
						</Row>
						<Row label={t("observe")} hint={t("observeHint")}>
							<Toggle checked={s?.observe ?? false} disabled={!s} onChange={(observe) => void set({ observe })} />
						</Row>
						{s?.observe && (
							<>
							<Row label={t("observeModel")} hint={t("observeModelHint")}>
								<Select value={s.observeModel ?? ""} onChange={(e) => void set({ observeModel: e.target.value })}>
									<option value="">{t("observeModelDefault")}</option>
									{models.map((m) => (
										<option key={`${m.provider}/${m.id}`} value={`${m.provider}/${m.id}`}>
											{m.name || m.id}
										</option>
									))}
								</Select>
							</Row>
							<Row label={t("observeEvery")}>
								<Input type="number" min={1} max={50} value={s.observeMinutes ?? 15} onChange={(e) => void set({ observeMinutes: Number(e.target.value) })} className="w-24" />
							</Row>
							</>
						)}
					</Section>

					{s && <VoiceSection s={s} set={set} />}

					<Section title={t("now")}>
						<div className="space-y-3 p-4">
							<Button variant="outline" disabled={busy} onClick={() => void checkNow()}>
								{busy ? t("checking") : t("check")}
							</Button>
							{report && <pre className="max-h-64 overflow-auto whitespace-pre-wrap rounded-lg bg-ink-950 p-3 font-mono text-xs leading-relaxed text-ink-300">{report}</pre>}
						</div>
					</Section>

					<Section title={t("alerts")}>
						{view?.alerts.length ? (
							<>
								{view.alerts.map((a) => (
									<div key={a.id} className="flex items-baseline gap-3 px-4 py-2.5 text-sm">
										<span className="shrink-0 text-xs text-ink-500">{time(a.at)}</span>
										<span className="text-ink-200">{a.text}</span>
									</div>
								))}
								<div className="px-4 py-2">
									<Button variant="ghost" onClick={() => void call("jarvis.alerts.clear").then(load)}>
										{t("clear")}
									</Button>
								</div>
							</>
						) : (
							<div className="px-4 py-4 text-sm text-ink-500">{t("noAlerts")}</div>
						)}
					</Section>

					<Section title={t("audit")}>
						{view?.audit.length ? (
							view.audit.slice(0, 20).map((a, i) => (
								<div key={`${a.at}-${i}`} className="flex items-center gap-3 px-4 py-2.5 text-sm">
									<span className="shrink-0 text-xs text-ink-500">{time(a.at)}</span>
									<span className="min-w-0 flex-1 truncate text-ink-200" title={a.summary}>
										{a.summary}
									</span>
									<Badge tone={a.verdict.startsWith("denied") || a.verdict === "blocked" ? "rose" : a.verdict === "alert" ? "ember" : a.verdict === "auto" ? "sky" : "moss"}>{a.verdict.replace(/\(.*\)/, "")}</Badge>
								</div>
							))
						) : (
							<div className="px-4 py-4 text-sm text-ink-500">{t("noAudit")}</div>
						)}
					</Section>

					<Section title={t("basic")}>
						<Row label={t("petName")}>
							<Input defaultValue={s?.petName ?? ""} key={s?.petName} maxLength={16} className="w-40" onBlur={(e) => e.target.value !== s?.petName && void set({ petName: e.target.value })} />
						</Row>
						<Row label={t("userName")} hint={t("userNameHint")}>
							<Input defaultValue={s?.userName ?? ""} key={`u${s?.userName}`} maxLength={16} className="w-40" onBlur={(e) => e.target.value !== s?.userName && void set({ userName: e.target.value })} />
						</Row>
						<Row label={t("bubbles")} hint={t("bubblesHint")}>
							<Toggle checked={s?.bubbles ?? true} disabled={!s} onChange={(bubbles) => void set({ bubbles })} />
						</Row>
						<Row label={t("night")}>
							<Toggle checked={s?.nightReminder ?? true} disabled={!s} onChange={(nightReminder) => void set({ nightReminder })} />
						</Row>
						<Row label={t("inject")} hint={t("injectHint")}>
							<Toggle checked={s?.inject ?? true} disabled={!s} onChange={(inject) => void set({ inject })} />
						</Row>
						<Row label={t("askAccess")} hint={t("askAccessHint")}>
							<Select value={s?.askAccess ?? "readonly"} onChange={(e) => void set({ askAccess: e.target.value as Settings["askAccess"] })} className="w-36">
								<option value="readonly">{t("readonly")}</option>
								<option value="edits">{t("edits")}</option>
							</Select>
						</Row>
						<div className="px-4 py-3 text-xs text-ink-500">{t("howTo")}</div>
					</Section>

					<Section title={t("profile")}>
						<div className="px-4 pt-3 text-xs text-ink-500">{t("profileHint")}</div>
						<div className="flex items-center gap-2 px-4 py-3">
							<Input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder={t("addPlaceholder")} onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && draft.trim() && void call("trait.add", { text: draft, layer: "preference" }).then(() => (setDraft(""), load()))} />
							<Button variant="outline" disabled={!draft.trim()} onClick={() => void call("trait.add", { text: draft, layer: "preference" }).then(() => (setDraft(""), load()))}>
								{t("add")}
							</Button>
						</div>
						{traits?.traits.length ? (
							traits.traits.slice(0, 60).map((x) => (
								<div key={x.id} className="flex items-center gap-3 px-4 py-2.5 text-sm">
									<Badge>{traits.layers[x.layer] ?? x.layer}</Badge>
									<span className="min-w-0 flex-1 text-ink-200 [overflow-wrap:anywhere]">{x.text}</span>
									<Badge tone={x.eff >= 0.7 ? "moss" : "muted"}>{x.eff >= 0.7 ? t("sure") : t("guess")}</Badge>
									{x.source !== "user" && (
										<Button variant="ghost" onClick={() => void call("trait.confirm", { id: x.id }).then(load)}>
											{t("confirm")}
										</Button>
									)}
									<button type="button" onClick={() => void call("trait.delete", { id: x.id }).then(load)} className="rounded-md p-1.5 text-ink-500 transition-colors hover:bg-rose-400/10 hover:text-rose-400">
										<Trash2 className="size-3.5" />
									</button>
								</div>
							))
						) : (
							<div className="px-4 py-4 text-sm text-ink-500">{t("empty")}</div>
						)}
						{!!traits?.traits.length && (
							<div className="px-4 py-2">
								<Button
									variant="danger"
									onClick={() =>
										void call("profile.clear", { confirm: "RESET" }).then(() => {
											toast(t("resetDone"));
											return load();
										})
									}
								>
									{t("reset")}
								</Button>
							</div>
						)}
					</Section>
				</div>
			</div>
		</div>
	);
}
