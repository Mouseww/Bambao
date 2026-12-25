// The goal handed to 问一下: the form that starts it, and the card that shows how it is going.
import { ASK_WATCH_DEFAULT_ROUNDS, ASK_WATCH_GOAL_MAX_CHARS, ASK_WATCH_MAX_ROUNDS, type AskWatch } from "@bambao/protocol";
import clsx from "clsx";
import { ChevronRight, Pause, Play, Square, Target } from "lucide-react";
import { useState } from "react";
import { controlWatch, startWatch } from "../lib/ask.ts";
import { localizeError } from "../lib/errors.ts";
import { defineMessages, useT } from "../lib/i18n.ts";

const M = defineMessages({
	zh: {
		open: "托管目标给问一下",
		goal: "要达成什么？写清楚做到什么算完成",
		rounds: "最多指令数",
		hint: "开始后问一下会直接给主代理发指令、纠正它并回答它的提问，不再逐条确认。权限请求仍由你决定。",
		start: "开始托管",
		cancel: "取消",
		active: "托管中",
		thinking: "正在判断下一步",
		paused: "已暂停",
		complete: "已完成",
		blocked: "需要你处理",
		limit: "指令数用完",
		pause: "暂停",
		resume: "继续",
		stop: "结束托管",
		log: "记录 {n}",
		kindInstruct: "指令",
		kindAnswer: "代答",
		kindComplete: "完成",
		kindBlocked: "受阻",
		kindNote: "提示",
	},
	en: {
		open: "Give Ask a goal to drive",
		goal: "What should be achieved? Say what counts as done",
		rounds: "Max instructions",
		hint: "Ask will instruct the main agent, correct it and answer its questions without asking you each time. Permission prompts stay yours.",
		start: "Start",
		cancel: "Cancel",
		active: "In charge",
		thinking: "Working out the next step",
		paused: "Paused",
		complete: "Complete",
		blocked: "Needs you",
		limit: "Out of instructions",
		pause: "Pause",
		resume: "Resume",
		stop: "Stop supervising",
		log: "Record {n}",
		kindInstruct: "Sent",
		kindAnswer: "Answered",
		kindComplete: "Done",
		kindBlocked: "Blocked",
		kindNote: "Note",
	},
});

const KIND = { instruct: "kindInstruct", answer: "kindAnswer", complete: "kindComplete", blocked: "kindBlocked", note: "kindNote" } as const;
const iconButton = "grid size-7 shrink-0 place-items-center rounded-md text-ink-400 hover:bg-ink-800 hover:text-ink-100";

function Form({ disabled }: { disabled: boolean }) {
	const t = useT(M);
	const [open, setOpen] = useState(false);
	const [goal, setGoal] = useState("");
	const [rounds, setRounds] = useState(ASK_WATCH_DEFAULT_ROUNDS);
	const [sending, setSending] = useState(false);
	if (!open) {
		return (
			<button type="button" disabled={disabled} onClick={() => setOpen(true)} className="flex w-full items-center gap-2 rounded-xl border hairline px-3 py-2 text-sm text-ink-300 hover:bg-ink-850 hover:text-ink-100 disabled:opacity-40">
				<Target className="size-4 shrink-0 text-ink-500" />
				{t("open")}
			</button>
		);
	}
	const submit = async () => {
		setSending(true);
		try {
			if (await startWatch(goal, rounds)) {
				setOpen(false);
				setGoal("");
			}
		} finally {
			setSending(false);
		}
	};
	return (
		<div className="rounded-xl border hairline bg-ink-850 px-3 py-2.5">
			<textarea
				autoFocus
				value={goal}
				maxLength={ASK_WATCH_GOAL_MAX_CHARS}
				onChange={(e) => setGoal(e.target.value)}
				placeholder={t("goal")}
				rows={3}
				className="block w-full resize-none rounded-lg bg-ink-900 px-2 py-1.5 text-sm text-ink-100 outline-none placeholder:text-ink-500 focus:ring-1 focus:ring-ink-600"
			/>
			<p className="mt-1.5 text-xs text-ink-500">{t("hint")}</p>
			<div className="mt-2 flex items-center gap-2">
				<label className="flex items-center gap-1.5 text-xs text-ink-400">
					{t("rounds")}
					<input type="number" min={1} max={ASK_WATCH_MAX_ROUNDS} value={rounds} onChange={(e) => setRounds(Number(e.target.value))} className="w-14 rounded-md bg-ink-900 px-2 py-1 text-xs text-ink-100 outline-none focus:ring-1 focus:ring-ink-600" />
				</label>
				<span className="flex-1" />
				<button type="button" onClick={() => setOpen(false)} className="rounded-md px-2.5 py-1 text-xs text-ink-300 hover:bg-ink-800 hover:text-ink-100">
					{t("cancel")}
				</button>
				<button type="button" disabled={!goal.trim() || sending} onClick={() => void submit()} className="rounded-md bg-ember-500 px-2.5 py-1 text-xs font-medium text-white hover:bg-ember-400 disabled:opacity-50">
					{t("start")}
				</button>
			</div>
		</div>
	);
}

function Card({ watch }: { watch: AskWatch }) {
	const t = useT(M);
	const [showLog, setShowLog] = useState(false);
	const active = watch.status === "active";
	return (
		<div className="rounded-xl border hairline bg-ink-850 px-3 py-2.5">
			<div className="flex items-center gap-2">
				<span className={clsx("size-2 shrink-0 rounded-full", active ? "animate-pulse bg-ember-400" : watch.status === "complete" ? "bg-moss-400" : "bg-ink-500")} />
				<span className="text-sm font-medium text-ink-100">{t(active && watch.thinking ? "thinking" : watch.status)}</span>
				<span className="font-mono text-xs text-ink-500 tabular-nums">
					{watch.rounds}/{watch.maxRounds}
				</span>
				<span className="flex-1" />
				{active && (
					<button type="button" onClick={() => void controlWatch("pause")} className={iconButton} title={t("pause")} aria-label={t("pause")}>
						<Pause className="size-3.5" />
					</button>
				)}
				{!active && watch.status !== "complete" && (
					<button type="button" onClick={() => void controlWatch("resume")} className={iconButton} title={t("resume")} aria-label={t("resume")}>
						<Play className="size-3.5" />
					</button>
				)}
				<button type="button" onClick={() => void controlWatch("stop")} className={iconButton} title={t("stop")} aria-label={t("stop")}>
					<Square className="size-3.5" />
				</button>
			</div>
			<p className="mt-1 line-clamp-2 text-sm break-words text-ink-300" title={watch.goal}>
				{watch.goal}
			</p>
			{watch.note && <p className="mt-1 line-clamp-4 text-xs break-words text-ink-400">{localizeError(watch.note)}</p>}
			{watch.log.length > 0 && (
				<>
					<button type="button" onClick={() => setShowLog(!showLog)} className="mt-1 flex items-center gap-1 text-xs text-ink-500 hover:text-ink-300" aria-expanded={showLog}>
						<ChevronRight className={clsx("size-3 transition-transform", showLog && "rotate-90")} />
						{t("log", { n: String(watch.log.length) })}
					</button>
					{showLog && (
						<ul className="mt-1 max-h-48 space-y-1.5 overflow-y-auto">
							{watch.log.map((e, i) => (
								<li key={`${e.at}-${i}`} className="text-xs break-words whitespace-pre-wrap text-ink-400">
									<span className="mr-1.5 text-ink-500">{t(KIND[e.kind])}</span>
									{e.text}
								</li>
							))}
						</ul>
					)}
				</>
			)}
		</div>
	);
}

export function AskWatchPanel({ watch, disabled }: { watch: AskWatch | undefined; disabled: boolean }) {
	return <div className="shrink-0 border-b hairline px-4 py-2">{watch ? <Card watch={watch} /> : <Form disabled={disabled} />}</div>;
}
