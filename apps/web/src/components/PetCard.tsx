import clsx from "clsx";
import { AppWindow, Check, Loader2, Send, ShieldAlert, TriangleAlert, X } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { CHOICE_TOOL } from "@bambao/protocol";
import { Markdown } from "./Markdown.tsx";
import { defineMessages, useT } from "../lib/i18n.ts";
import { usePrefs } from "../lib/prefs.ts";
import type { PetAlert, PetApproval, PetJob, PetLive } from "../lib/petLive.ts";

const M = defineMessages({
	zh: {
		wants: "{name}想动一下你的电脑",
		allow: "允许",
		deny: "拒绝",
		risky: "风险较高",
		normal: "一般操作",
		left: "{n} 秒后自动拒绝",
		placeholder: "对{name}说点什么…",
		send: "发送",
		open: "打开主窗口",
		close: "收起",
		working: "正在处理",
		thinking: "在想…",
		tool: "正在用 {tool}",
		choosing: "在等你选择",
		answer: "回复",
		failed: "没办成",
		stopped: "已停止",
		stop: "停止",
		hint: "只看不改。要改文件请在设置里允许",
		dismissAll: "全部忽略",
		later: "先不用",
		alertTitle: "{n} 条提醒",
	},
	en: {
		wants: "{name} wants to act on your computer",
		allow: "Allow",
		deny: "Deny",
		risky: "Higher risk",
		normal: "Routine",
		left: "Denied automatically in {n}s",
		placeholder: "Tell {name} something…",
		send: "Send",
		open: "Open main window",
		close: "Close",
		working: "Working on it",
		thinking: "Thinking…",
		tool: "Using {tool}",
		choosing: "Waiting for your choice",
		answer: "Reply",
		failed: "Could not do it",
		stopped: "Stopped",
		stop: "Stop",
		hint: "Read-only. Allow edits in Settings",
		dismissAll: "Dismiss all",
		later: "Not now",
		alertTitle: "{n} alerts",
	},
});

export const CARD_W = 288;
const BUBBLE_MIN_MS = 3500;
const DISMISSED_KEY = "bambao.pet.alertsSeen";
const ALERT_MAX_AGE = 24 * 3600_000;

const loadSeen = (): Set<string> => {
	try {
		return new Set(JSON.parse(localStorage.getItem(DISMISSED_KEY) ?? "[]") as string[]);
	} catch {
		return new Set();
	}
};

/** How long a line stays up: long ones need longer to read. */
export const bubbleMs = (text: string) => Math.min(14_000, Math.max(BUBBLE_MIN_MS, text.length * 180));

interface Props {
	live: PetLive | null;
	askOpen: boolean;
	/** The right-click menu, shown in the same stack above her. */
	menu?: ReactNode;
	/** Height reported to the window so it can grow to fit. */
	onHeight: (h: number) => void;
	onDecide: (id: string, ok: boolean) => void;
	onAsk: (prompt: string) => void;
	onStop: (jobId: string) => void;
	onOpenMain: () => void;
	onClose: () => void;
}

/**
 * Everything the pet says or asks, as one card above her: a decision she needs (device actions wait here), what she
 * is doing, her latest line, and a one-line box to ask her something. Drawn like the app's menus and dialogs.
 */
export function PetCard({ live, askOpen, menu, onHeight, onDecide, onAsk, onStop, onOpenMain, onClose }: Props) {
	const t = useT(M);
	const root = useRef<HTMLDivElement>(null);
	// The default name is Chinese (八宝); in an English sentence ("Tell 八宝 something...") it reads as Bambao. A name the user chose stays.
	const lang = usePrefs((s) => s.lang);
	const rawName = live?.name ?? "Bambao";
	const name = lang === "zh" || rawName !== "八宝" ? rawName : "Bambao";
	const approval = live?.approvals[0];
	const job = live?.jobs[0];

	// Patrol alerts stay on the card until dismissed, so several at once are all readable; dismissals survive a restart.
	// Declared before `line` below, which reads `seen` (using it earlier throws a TDZ error as soon as a patrol alert arrives).
	const [seen, setSeen] = useState(loadSeen);
	const dismiss = (ids: string[]) =>
		setSeen((cur) => {
			const next = new Set([...cur, ...ids]);
			localStorage.setItem(DISMISSED_KEY, JSON.stringify([...next].slice(-60)));
			return next;
		});

	// The line she said last stays up for a while, then goes (a decision or the ask box keeps the card open).
	const [shown, setShown] = useState<string>("");
	const bubble = live?.bubble;
	useEffect(() => {
		if (!bubble || Date.now() - bubble.at > 15_000) return;
		setShown(bubble.id);
		const timer = window.setTimeout(() => setShown((s) => (s === bubble.id ? "" : s)), bubbleMs(bubble.text));
		return () => window.clearTimeout(timer);
	}, [bubble?.id]); // eslint-disable-line react-hooks/exhaustive-deps
	// an alert already listed on the card does not also need a bubble
	const line = bubble && shown === bubble.id && !(live?.alerts ?? []).some((a) => a.text === bubble.text && !seen.has(a.id)) ? bubble : null;

	const [, tick] = useState(0);
	useEffect(() => {
		if (!approval) return;
		const id = window.setInterval(() => tick((n) => n + 1), 500);
		return () => window.clearInterval(id);
	}, [approval?.id]); // eslint-disable-line react-hooks/exhaustive-deps

	const busy = live && (live.state === "thinking" || live.state === "working") && !approval;
	const alerts = (live?.alerts ?? []).filter((a) => !seen.has(a.id) && (live?.now ?? Date.now()) - a.at < ALERT_MAX_AGE);
	const [hiddenJob, setHiddenJob] = useState("");
	const showJob = job && job.id !== hiddenJob && (job.status === "running" || Date.now() - job.at < 600_000) && askOpen;
	const visible = Boolean(approval || line || askOpen || busy || menu || alerts.length);

	useEffect(() => {
		const el = root.current;
		if (!el) return onHeight(0);
		onHeight(visible ? Math.ceil(el.getBoundingClientRect().height) : 0);
		const ro = new ResizeObserver(() => onHeight(Math.ceil(el.getBoundingClientRect().height)));
		ro.observe(el);
		return () => ro.disconnect();
	}, [visible, onHeight]);

	if (!visible) return null;
	return (
		<div ref={root} data-pet-card className="flex w-full flex-col items-stretch gap-1.5 px-1 pb-1.5" style={{ width: CARD_W }} onPointerDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
			{approval ? (
				<ApprovalCard a={approval} name={name} onDecide={onDecide} />
			) : (
				<>
					{showJob && job && <JobCard job={job} onStop={onStop} onHide={() => setHiddenJob(job.id)} onAsk={onAsk} />}
					{line && !showJob && (
						<div className={clsx("animate-pop relative rounded-xl border bg-pop px-3 py-2 text-sm leading-relaxed text-ink-100 sheen", line.mood === "error" ? "border-rose-400/40" : "border-ink-700")}>
							{line.text}
						</div>
					)}
					{busy && !line && !askOpen && (
						<div className="animate-fade flex items-center gap-1.5 self-center rounded-full border border-ink-700 bg-pop px-2.5 py-1 text-xs text-ink-300 sheen">
							<Loader2 className="size-3 animate-spin text-ember-400" />
							{live?.state === "working" && live.tool ? (live.tool === CHOICE_TOOL || live.tool.endsWith(`__${CHOICE_TOOL}`) ? t("choosing") : t("tool", { tool: live.tool })) : t("thinking")}
						</div>
					)}
					{alerts.length > 0 && !menu && <AlertList alerts={alerts} onDismiss={(ids) => dismiss(ids)} onAsk={onAsk} />}
					{menu}
					{askOpen && <AskBox name={name} onAsk={onAsk} onOpenMain={onOpenMain} onClose={onClose} busy={job?.status === "running"} />}
				</>
			)}
		</div>
	);
}

function ApprovalCard({ a, name, onDecide }: { a: PetApproval; name: string; onDecide: (id: string, ok: boolean) => void }) {
	const t = useT(M);
	const left = Math.max(0, Math.ceil((a.expires - Date.now()) / 1000));
	const risky = a.level === "danger";
	return (
		<div role="alertdialog" className={clsx("animate-pop rounded-xl border bg-pop p-3 sheen", risky ? "border-rose-400/45" : "border-ink-700")}>
			<div className="flex items-center gap-2">
				<ShieldAlert className={clsx("size-4 shrink-0", risky ? "text-rose-400" : "text-ember-400")} />
				<b className="flex-1 truncate text-sm font-semibold text-ink-100">{t("wants", { name })}</b>
				<span className={clsx("rounded-full px-2 py-0.5 text-xs font-medium", risky ? "bg-rose-400/12 text-rose-400" : "bg-ink-800 text-ink-300")}>{risky ? t("risky") : t("normal")}</span>
			</div>
			<p className="mt-2 text-sm leading-relaxed text-ink-100 [overflow-wrap:anywhere]">{a.summary}</p>
			{a.detail && <pre className="mt-1.5 max-h-24 overflow-y-auto whitespace-pre-wrap rounded-lg bg-ink-950 px-2.5 py-1.5 font-mono text-xs leading-relaxed text-ink-400 [overflow-wrap:anywhere]">{a.detail}</pre>}
			<div className="mt-2.5 flex items-center gap-2">
				<button
					type="button"
					onClick={() => onDecide(a.id, true)}
					className={clsx("btn-glow inline-flex flex-1 items-center justify-center gap-1.5 rounded-[10px] px-3 py-1.5 text-sm font-medium text-white transition-[background-color,transform] duration-150 active:scale-[0.97]", risky ? "bg-rose-400 hover:bg-rose-400/85" : "bg-ember-500 hover:bg-ember-400")}
				>
					<Check className="size-3.5" />
					{t("allow")}
				</button>
				<button type="button" onClick={() => onDecide(a.id, false)} className="inline-flex flex-1 items-center justify-center rounded-[10px] border border-ink-700 px-3 py-1.5 text-sm font-medium text-ink-200 transition-[background-color,transform] duration-150 hover:bg-ink-850 active:scale-[0.97]">
					{t("deny")}
				</button>
			</div>
			<div className="mt-2 h-0.5 overflow-hidden rounded-full bg-ink-800" title={t("left", { n: left })}>
				<div className="h-full bg-ink-500 transition-[width] duration-500 ease-linear" style={{ width: `${Math.min(100, (left * 1000 * 100) / Math.max(1, a.expires - a.at))}%` }} />
			</div>
		</div>
	);
}

function JobCard({ job, onStop, onHide, onAsk }: { job: PetJob; onStop: (id: string) => void; onHide: () => void; onAsk: (prompt: string) => void }) {
	const t = useT(M);
	const running = job.status === "running";
	return (
		<div className="animate-pop rounded-xl border border-ink-700 bg-pop p-3 text-sm sheen">
			<div className="flex items-center gap-2 text-xs text-ink-400">
				{running ? <Loader2 className="size-3 animate-spin text-ember-400" /> : job.status === "done" ? <Check className="size-3 text-moss-400" /> : <X className="size-3 text-rose-400" />}
				<span className="min-w-0 flex-1 truncate">{job.prompt}</span>
				{running && (
					<button type="button" onClick={() => onStop(job.id)} className="rounded-md px-1.5 py-0.5 text-ink-300 hover:bg-ink-800 hover:text-ink-100">
						{t("stop")}
					</button>
				)}
				<button type="button" onClick={onHide} title={t("close")} className="rounded-md p-1 text-ink-400 transition-colors hover:bg-ink-800 hover:text-ink-100">
					<X className="size-3.5" />
				</button>
			</div>
			{(job.text || !running) && <div className="mt-1.5 max-h-56 overflow-y-auto text-sm leading-relaxed text-ink-100 [&_h1]:text-base [&_h2]:text-sm [&_h3]:text-sm [&_pre]:text-xs">
					{job.text ? <Markdown text={job.text} live={running} /> : <p>{job.status === "aborted" ? t("stopped") : t("failed")}</p>}
				</div>}
			{!running && job.choices && job.choices.length > 0 && (
				<div className="mt-2 flex flex-wrap items-center gap-1.5">
					{job.choices.map((c, i) => (
						<button
							key={c}
							type="button"
							onClick={() => onAsk(c)}
							className={clsx(
								"inline-flex items-center justify-center rounded-[10px] px-3 py-1 text-sm font-medium transition-[background-color,transform] duration-150 active:scale-[0.97]",
								i === 0 ? "btn-glow bg-ember-500 text-white hover:bg-ember-400" : "border border-ink-700 text-ink-200 hover:bg-ink-850",
							)}
						>
							{c}
						</button>
					))}
				</div>
			)}
		</div>
	);
}

function AskBox({ name, onAsk, onOpenMain, onClose, busy }: { name: string; onAsk: (p: string) => void; onOpenMain: () => void; onClose: () => void; busy: boolean }) {
	const t = useT(M);
	const [text, setText] = useState("");
	const input = useRef<HTMLInputElement>(null);
	useEffect(() => input.current?.focus(), []);
	const send = () => {
		const v = text.trim();
		if (!v || busy) return;
		onAsk(v);
		setText("");
	};
	return (
		<div className="animate-pop flex items-center gap-1 rounded-xl border border-ink-700 bg-pop p-1.5 sheen">
			<input
				ref={input}
				value={text}
				onChange={(e) => setText(e.target.value)}
				onKeyDown={(e) => {
					if (e.key === "Enter" && !e.nativeEvent.isComposing) send();
					if (e.key === "Escape") onClose();
				}}
				placeholder={t("placeholder", { name })}
				className="min-w-0 flex-1 rounded-lg bg-transparent px-2 py-1.5 text-sm text-ink-100 placeholder:text-ink-500 focus:outline-none"
			/>
			<button type="button" onClick={send} disabled={!text.trim() || busy} title={t("send")} className="rounded-lg p-1.5 text-ink-300 transition-colors hover:bg-ink-800 hover:text-ink-100 disabled:opacity-40">
				<Send className="size-4" />
			</button>
			<button type="button" onClick={onOpenMain} title={t("open")} className="rounded-lg p-1.5 text-ink-400 transition-colors hover:bg-ink-800 hover:text-ink-100">
				<AppWindow className="size-4" />
			</button>
			<button type="button" onClick={onClose} title={t("close")} className="rounded-lg p-1.5 text-ink-400 transition-colors hover:bg-ink-800 hover:text-ink-100">
				<X className="size-4" />
			</button>
		</div>
	);
}

function AlertList({ alerts, onDismiss, onAsk }: { alerts: PetAlert[]; onDismiss: (ids: string[]) => void; onAsk: (prompt: string) => void }) {
	const t = useT(M);
	return (
		<div className="animate-pop rounded-xl border border-rose-400/35 bg-pop p-1.5 text-sm sheen">
			{alerts.length > 1 && (
				<div className="flex items-center gap-2 px-2 pb-1 pt-0.5 text-xs text-ink-400">
					<span className="flex-1">{t("alertTitle", { n: alerts.length })}</span>
					<button type="button" onClick={() => onDismiss(alerts.map((a) => a.id))} className="rounded-md px-1.5 py-0.5 text-ink-300 transition-colors hover:bg-ink-800 hover:text-ink-100">
						{t("dismissAll")}
					</button>
				</div>
			)}
			<div className="max-h-52 space-y-0.5 overflow-y-auto">
				{alerts.map((a) => (
					<div key={a.id} className="rounded-lg px-2 py-1.5 hover:bg-[rgb(var(--hair)/0.05)]">
						<div className="flex items-start gap-2">
							<TriangleAlert className="mt-0.5 size-3.5 shrink-0 text-rose-400" />
							<span className="min-w-0 flex-1 leading-relaxed text-ink-100 [overflow-wrap:anywhere]">{a.text}</span>
							<button type="button" onClick={() => onDismiss([a.id])} className="shrink-0 rounded-md p-1 text-ink-500 transition-colors hover:bg-ink-800 hover:text-ink-100">
								<X className="size-3.5" />
							</button>
						</div>
						{a.choices && a.choices.length > 0 && (
							<div className="mt-1.5 flex items-center gap-2 pl-5">
								{a.choices.map((c) => (
									<button
										key={c.label}
										type="button"
										onClick={() => {
											onAsk(c.prompt);
											onDismiss([a.id]);
										}}
										className="btn-glow inline-flex flex-1 items-center justify-center rounded-[10px] bg-ember-500 px-3 py-1 text-sm font-medium text-white transition-[background-color,transform] duration-150 hover:bg-ember-400 active:scale-[0.97]"
									>
										{c.label}
									</button>
								))}
								<button type="button" onClick={() => onDismiss([a.id])} className="inline-flex flex-1 items-center justify-center rounded-[10px] border border-ink-700 px-3 py-1 text-sm font-medium text-ink-200 transition-[background-color,transform] duration-150 hover:bg-ink-850 active:scale-[0.97]">
									{t("later")}
								</button>
							</div>
						)}
					</div>
				))}
			</div>
		</div>
	);
}
