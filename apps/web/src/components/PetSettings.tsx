import { PawPrint, ShieldCheck, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { defineMessages, useT } from "../lib/i18n.ts";
import { PET_PLUGIN } from "../lib/petLive.ts";
import { pluginActive, pluginCall, toast, useStore } from "../lib/store.ts";
import { Badge, Button, Empty, Input, PageHeader, Select } from "./ui.tsx";
import { Row, Section, Segmented, Toggle } from "./SettingsView.tsx";

const M = defineMessages({
	zh: {
		title: "八宝",
		subtitle: "桌面上的熊猫少女：看着你的 Agent，认识你，也替你照看这台电脑",
		off: "桌宠插件已停用。到「Bambao 插件」里重新启用后即可使用",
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
	},
	en: {
		title: "Bambao pet",
		subtitle: "The panda girl on your desktop: she follows your agent, gets to know you, and looks after this computer",
		off: "The pet plugin is switched off. Re-enable it under Bambao Plugins",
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
}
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

const call = <T,>(method: string, params: Record<string, unknown> = {}) => pluginCall<T>(PET_PLUGIN, method, params);
const time = (at: number) => new Date(at).toLocaleString(undefined, { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });

export function PetSettings() {
	const t = useT(M);
	const enabled = useStore((s) => pluginActive(s.plugins, PET_PLUGIN));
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
	return (
		<div className="flex min-h-0 flex-1 flex-col">
			<PageHeader title={t("title")} subtitle={t("subtitle")} />
			<div className="min-h-0 flex-1 overflow-y-auto p-4 @3xl:p-8">
				<div className="max-w-2xl space-y-8">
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
					</Section>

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
