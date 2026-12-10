import { Mic } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { VoiceEngine, VoiceState } from "@bambao/protocol";
import { defineMessages, useT } from "../lib/i18n.ts";
import { installRuntime, jobFraction, syncServerEnv, useRuntimes } from "../lib/runtimes.ts";
import { pluginActive, pluginCall, toast, useStore } from "../lib/store.ts";
import { Button, Empty, Field, Input, PageHeader, Select } from "./ui.tsx";

const M = defineMessages({
	zh: {
		title: "语音输入",
		subtitle: "把说的话转成文字填进输入框。可以用浏览器自带的识别（免费，不用配置），也可以用自己的转写网关",
		engine: "识别引擎",
		engineBrowser: "浏览器自带（免费）",
		engineGateway: "网关",
		engineLocal: "本地离线（SenseVoice）",
		engineLocalHint: "在本机离线识别，录音不出本机，不用网关也不用联网（首次需下载约 190 MB）。支持中文、粤语、英语、日语、韩语",
		localDesktopOnly: "本地识别需要在桌面版里安装，当前环境不支持",
		localInstalled: "已安装",
		localNot: "未安装",
		localInstalling: "安装中…",
		localInstall: "安装本地识别",
		localReady: "本地识别已就绪。选好语言后点「保存」即可使用",
		localRestart: "已安装，但还没有生效，请重启应用后再试",
		localLanguageHint: "留空则自动识别。可填 zh、en、ja、ko、yue；其他值按自动识别处理",
		privacyLocal: "录音只在本机处理，不会发送到任何地方，也不会保存。",
		engineBrowserHint: "使用系统浏览器内核自带的语音识别，不用配置网关。是否可用取决于当前环境，不能用时请改选「网关」",
		engineGatewayHint: "把录音发给你选择的转写网关识别，需要选择网关和模型",
		off: "语音插件已停用。到「Bambao 插件」里重新启用后即可使用",
		gateway: "网关",
		pick: "选择网关",
		model: "识别模型",
		modelHint: "OpenAI 兼容网关填 whisper-1、gpt-4o-transcribe 等；Gemini 网关填 gemini-2.0-flash 等支持音频的模型",
		language: "语言",
		languageHint: "留空则自动识别。填 zh、en、ja 等可提高准确率",
		anthropic: "Anthropic 协议的网关不支持语音转文字",
		save: "保存",
		saved: "已保存",
		noGateways: "还没有可用的网关",
		addGateway: "去添加 AI 网关",
		use: "使用方法：在输入框右下角点击麦克风开始说话，再点一次结束，识别结果会插入光标处。单次最长约 2 分钟。",
		privacy: "录音会发送到你选择的网关进行识别，不会保存在本机。",
	},
	en: {
		title: "Voice input",
		subtitle: "Turn speech into text in the input box. Use the browser's built-in recogniser (free, no setup) or your own transcription gateway",
		engine: "Recognition engine",
		engineBrowser: "Built-in browser (free)",
		engineGateway: "Gateway",
		engineLocal: "Local, offline (SenseVoice)",
		engineLocalHint: "Recognises speech on this machine: recordings never leave it, and no gateway or internet is needed (about 190 MB to download once). Chinese, Cantonese, English, Japanese and Korean",
		localDesktopOnly: "Local recognition has to be installed from the desktop app; this environment can't",
		localInstalled: "Installed",
		localNot: "Not installed",
		localInstalling: "Installing…",
		localInstall: "Install local recognition",
		localReady: "Local recognition is ready. Pick a language and click Save to use it",
		localRestart: "Installed but not active yet; restart the app and try again",
		localLanguageHint: "Leave empty to auto-detect. Use zh, en, ja, ko or yue; anything else is auto-detected",
		privacyLocal: "Recordings are processed on this machine only: they are sent nowhere and not kept.",
		engineBrowserHint: "Uses the speech recognition built into the browser engine; no gateway needed. Whether it works depends on the environment: if it doesn't, choose Gateway",
		engineGatewayHint: "Sends the recording to the transcription gateway you choose; needs a gateway and a model",
		off: "The voice plugin is switched off. Re-enable it under Bambao Plugins",
		gateway: "Gateway",
		pick: "Choose a gateway",
		model: "Transcription model",
		modelHint: "On OpenAI-compatible gateways use whisper-1, gpt-4o-transcribe and the like; on Gemini use a model that accepts audio, such as gemini-2.0-flash",
		language: "Language",
		languageHint: "Leave empty to auto-detect. Entering zh, en, ja… improves accuracy",
		anthropic: "Anthropic-format gateways can't transcribe speech",
		save: "Save",
		saved: "Saved",
		noGateways: "No gateways available yet",
		addGateway: "Add an AI gateway",
		use: "To use it, click the microphone at the bottom right of the input box, speak, and click again to finish. The text is inserted at the cursor. Up to about 2 minutes at a time.",
		privacy: "Recordings are sent to the gateway you choose for transcription and are not kept on this machine.",
	},
});

const LOCAL_RUNTIMES = ["sherpa-onnx", "sensevoice"];

/**
 * Install status and the install button of the runtimes a local engine is made of (recognition by default; speech output passes
 * its own list and wording). Outside the desktop app it can only say so.
 */
export function LocalEngine({ ready, onChange, runtimes = LOCAL_RUNTIMES, labels }: { ready: boolean; onChange: () => void; runtimes?: string[]; labels?: { install: string; ready: string } }) {
	const t = useT(M);
	const available = useRuntimes((s) => s.available);
	const allItems = useRuntimes((s) => s.items);
	const jobs = useRuntimes((s) => s.jobs);
	const [busy, setBusy] = useState(false);
	// Outside the desktop app nothing can be installed here, but the server may already have the runtimes (started from source with them set).
	if (!available) return ready ? <p className="text-xs text-emerald-400">{labels?.ready ?? t("localReady")}</p> : <p className="text-xs text-ink-400">{t("localDesktopOnly")}</p>;
	const installed = (id: string) => Boolean(allItems.find((i) => i.id === id)?.installed);
	const missing = runtimes.filter((id) => !installed(id));
	const install = async () => {
		setBusy(true);
		for (const id of missing) {
			await installRuntime(id);
			if (!useRuntimes.getState().items.find((i) => i.id === id)?.installed) break;
		}
		await syncServerEnv();
		setBusy(false);
		onChange();
	};
	return (
		<div className="space-y-3 rounded-xl border hairline p-4 text-sm">
			{runtimes.map((id) => {
				const item = allItems.find((i) => i.id === id);
				const job = jobs[id];
				const running = Boolean(job && !job.finished);
				const fraction = job ? jobFraction(job) : null;
				return (
					<div key={id} className="flex items-center justify-between gap-3">
						<div className="min-w-0">
							<div className="text-ink-100">{item?.name ?? id}</div>
							<div className="truncate text-xs text-ink-400">
								{item ? `${item.sizeMb} MB` : ""}
								{job?.finished && !job.ok && job.error ? ` · ${job.error}` : ""}
							</div>
						</div>
						<span className="shrink-0 text-xs text-ink-300">{installed(id) ? t("localInstalled") : running ? (fraction !== null ? `${Math.round(fraction * 100)}%` : t("localInstalling")) : t("localNot")}</span>
					</div>
				);
			})}
			{missing.length > 0 ? (
				<Button variant="primary" disabled={busy} onClick={() => void install()}>
					{busy ? t("localInstalling") : (labels?.install ?? t("localInstall"))}
				</Button>
			) : (
				<p className={ready ? "text-xs text-emerald-400" : "text-xs text-amber-400"}>{ready ? (labels?.ready ?? t("localReady")) : t("localRestart")}</p>
			)}
		</div>
	);
}

export function VoiceSettings() {
	const t = useT(M);
	const enabled = useStore((s) => pluginActive(s.plugins, "voice"));
	const [gateways, setGateways] = useState<{ id: string; name: string; format: string; enabled?: boolean }[]>([]);
	const [form, setForm] = useState<{ engine: VoiceEngine; gatewayId: string; model: string; language: string }>({ engine: "browser", gatewayId: "", model: "", language: "" });
	const [loaded, setLoaded] = useState(false);
	const [busy, setBusy] = useState(false);
	const [localReady, setLocalReady] = useState(false);
	const runtimesAvailable = useRuntimes((s) => s.available);
	const reloadLocalReady = () => void pluginCall<VoiceState>("voice", "state").then((s) => s && setLocalReady(s.localReady));

	useEffect(() => {
		const client = useStore.getState().client;
		void client?.rpc("gateway.list", {}).then((list) => setGateways(list.filter((g) => g.enabled !== false)));
		if (!enabled) return setLoaded(true);
		void pluginCall<VoiceState>("voice", "state").then((s) => {
			if (s) {
				setForm({ engine: s.engine, gatewayId: s.gatewayId, model: s.model, language: s.language });
				setLocalReady(s.localReady);
			}
			setLoaded(true);
		});
	}, [enabled]);

	const options = useMemo(() => gateways.filter((g) => g.format !== "anthropic-messages"), [gateways]);
	const chosen = gateways.find((g) => g.id === form.gatewayId);

	const save = async () => {
		setBusy(true);
		const res = await pluginCall<VoiceState>("voice", "configure", form);
		setBusy(false);
		if (res) toast(t("saved"));
	};

	const engineField = (
		<Field label={t("engine")} hint={t(form.engine === "browser" ? "engineBrowserHint" : form.engine === "local" ? "engineLocalHint" : "engineGatewayHint")}>
			<Select value={form.engine} onChange={(e) => setForm({ ...form, engine: e.target.value as VoiceEngine })}>
				<option value="browser">{t("engineBrowser")}</option>
				<option value="gateway">{t("engineGateway")}</option>
				{(runtimesAvailable || form.engine === "local" || localReady) &&<option value="local">{t("engineLocal")}</option>}
			</Select>
		</Field>
	);

	return (
		<div className="flex min-h-0 flex-1 flex-col">
			<PageHeader title={t("title")} subtitle={t("subtitle")} />
			<div className="min-h-0 flex-1 overflow-y-auto p-4 @3xl:p-8">
				<div className="max-w-2xl space-y-5">
					{!enabled ? (
						<Empty icon={<Mic className="size-5" />} title={t("off")} />
					) : form.engine === "gateway" && loaded && gateways.length === 0 ? (
						<>
							{engineField}
							<Empty icon={<Mic className="size-5" />} title={t("noGateways")} />
						</>
					) : (
						<>
							{engineField}
							{form.engine === "gateway" && (
							<>
							<Field label={t("gateway")}>
								<Select value={form.gatewayId} onChange={(e) => setForm({ ...form, gatewayId: e.target.value })}>
									<option value="">{t("pick")}</option>
									{options.map((g) => (
										<option key={g.id} value={g.id}>
											{g.name}
										</option>
									))}
								</Select>
							</Field>
							{chosen?.format === "anthropic-messages" && <p className="text-xs text-rose-400">{t("anthropic")}</p>}
							<Field label={t("model")} hint={t("modelHint")}>
								<Input value={form.model} onChange={(e) => setForm({ ...form, model: e.target.value })} placeholder="whisper-1" spellCheck={false} className="font-mono" />
							</Field>
							</>
							)}
							{form.engine === "local" && <LocalEngine ready={localReady} onChange={reloadLocalReady} />}
							<Field label={t("language")} hint={t(form.engine === "local" ? "localLanguageHint" : "languageHint")}>
								<Input value={form.language} onChange={(e) => setForm({ ...form, language: e.target.value })} placeholder="zh" className="w-32" />
							</Field>
							<Button variant="primary" disabled={busy || (form.engine === "gateway" && (!form.gatewayId || !form.model.trim()))} onClick={() => void save()}>
								{t("save")}
							</Button>
							<div className="space-y-1.5 rounded-xl border hairline bg-ink-900/40 p-4 text-xs leading-relaxed text-ink-400">
								<p>{t("use")}</p>
								<p className="text-ink-500">{t(form.engine === "local" ? "privacyLocal" : "privacy")}</p>
							</div>
						</>
					)}
				</div>
			</div>
		</div>
	);
}
