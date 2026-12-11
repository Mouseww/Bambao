import clsx from "clsx";
import { CircleCheck, OctagonAlert, Pause, Pencil, Play, RefreshCw, Target, Trash2, X } from "lucide-react";
import { useEffect, useState } from "react";
import { GOAL_DEFAULT_TURNS, type GoalState, type GoalStatus, goalActiveMs } from "@bambao/protocol";
import { formatGoalElapsed } from "../lib/goalTime.ts";
import { defineMessages, useT } from "../lib/i18n.ts";
import { GoalTurns } from "./GoalTurns.tsx";
import { controlGoal, setGoalCompose, useStore } from "../lib/store.ts";

const M = defineMessages({
	zh: {
		active: "自动推进中",
		paused: "已暂停",
		complete: "已完成",
		blocked: "需要你介入",
		limit: "已达轮数上限",
		pause: "暂停",
		resume: "继续",
		resumeMore: "再给 {n} 轮",
		edit: "编辑目标",
		editing: "正在编辑…",
		clear: "清除目标",
		dismiss: "关闭",
		expand: "展开全文",
		collapse: "收起",
		time: "已用时间（暂停期间不计）",
		hint: "Agent 会一轮接一轮地自己推进，直到报告完成、受阻或用完轮数。中途发消息会作为补充指示，目标继续。",
	},
	en: {
		active: "Working on it",
		paused: "Paused",
		complete: "Done",
		blocked: "Needs you",
		limit: "Turn limit reached",
		pause: "Pause",
		resume: "Resume",
		resumeMore: "{n} more turns",
		edit: "Edit goal",
		editing: "Editing…",
		clear: "Clear goal",
		dismiss: "Dismiss",
		expand: "Show all",
		collapse: "Show less",
		time: "Time worked (pauses not counted)",
		hint: "The agent keeps taking turns on its own until it reports the goal done, blocked, or runs out of turns. Messages you send meanwhile steer it; the goal carries on.",
	},
});

const TONE: Record<GoalStatus, string> = {
	active: "text-ember-300",
	paused: "text-ink-400",
	complete: "text-moss-400",
	blocked: "text-amber-300",
	limit: "text-amber-300",
};

/** The row's outline: quiet while it runs or waits, tinted when it needs the user or is done. */
const EDGE: Record<GoalStatus, string> = {
	active: "border-ink-700",
	paused: "border-ink-700",
	complete: "border-moss-400/35",
	blocked: "border-amber-300/40",
	limit: "border-amber-300/40",
};

function StatusMark({ status }: { status: GoalStatus }) {
	if (status === "active") return <span className="goal-pulse size-[7px] shrink-0 rounded-full bg-ember-400" aria-hidden />;
	const cls = clsx("size-3.5 shrink-0", TONE[status]);
	if (status === "complete") return <CircleCheck className={cls} />;
	if (status === "blocked") return <OctagonAlert className={cls} />;
	if (status === "limit") return <RefreshCw className={cls} />;
	return <Target className={cls} />;
}

/** Working time, ticking once a second while the goal is active. */
function useGoalTime(goal: GoalState): number | null {
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		if (goal.status !== "active") return;
		const timer = setInterval(() => setNow(Date.now()), 1000);
		return () => clearInterval(timer);
	}, [goal.status]);
	return goalActiveMs(goal, Math.max(now, goal.activeSince ?? 0));
}

function IconButton({ title, onClick, hot = false, children }: { title: string; onClick: () => void; hot?: boolean; children: React.ReactNode }) {
	return (
		<button
			type="button"
			onClick={onClick}
			title={title}
			aria-label={title}
			className={clsx("grid size-7 shrink-0 place-items-center rounded-md transition-colors", hot ? "bg-ember-500/12 text-ember-300 hover:bg-ember-500/20" : "text-ink-400 hover:bg-ink-800 hover:text-ink-100")}
		>
			{children}
		</button>
	);
}

/**
 * The open conversation's /goal as the composer's top edge, after the Codex desktop app: status, objective, time worked and
 * turns, with pause or resume, edit and clear. Click the objective to read it whole.
 */
export function GoalBar() {
	const goal = useStore((s) => s.session?.goal ?? null);
	const editing = useStore((s) => s.goalCompose?.mode === "edit" && s.goalCompose.sessionId === s.session?.id);
	const [open, setOpen] = useState(false);
	if (!goal) return null;
	return <GoalRow goal={goal} editing={editing} open={open} onToggle={() => setOpen(!open)} />;
}

function GoalRow({ goal, editing, open, onToggle }: { goal: GoalState; editing: boolean; open: boolean; onToggle: () => void }) {
	const t = useT(M);
	const ms = useGoalTime(goal);
	const done = goal.status === "complete";
	// Blocked and done say why in the objective's place; the objective stays in the tooltip.
	const said = (goal.status === "blocked" || done) && goal.note ? goal.note : null;
	const text = editing ? t("editing") : (said ?? goal.objective);
	return (
		<div className={clsx("mx-4 flex min-w-0 gap-2 rounded-t-xl border border-b-0 bg-pop px-3 text-xs text-ink-400 md:mx-5", EDGE[goal.status], open ? "items-start py-2" : "h-9 items-center")}>
			<span className={clsx("flex shrink-0 items-center gap-1.5", open && "h-7")}>
				<StatusMark status={goal.status} />
				<span className={clsx("font-medium", goal.status === "active" || goal.status === "paused" ? "text-ink-100" : TONE[goal.status])}>{t(goal.status)}</span>
			</span>
			<button
				type="button"
				onClick={onToggle}
				disabled={editing}
				title={open ? t("collapse") : `${goal.objective}\n\n${t("hint")}`}
				aria-expanded={open}
				className={clsx("min-w-0 flex-1 text-left", open ? "line-clamp-4 py-1.5 whitespace-pre-wrap text-ink-200" : "truncate", said && !open && "text-ink-300")}
			>
				{open && said ? `${goal.objective}\n${said}` : text}
			</button>
			<span className={clsx("flex shrink-0 items-center gap-1.5 font-mono", open && "h-7")}>
				{ms !== null && (
					<span title={t("time")} className="text-ink-400">
						{formatGoalElapsed(ms)}
					</span>
				)}
				{ms !== null && <span className="text-ink-600">·</span>}
				<GoalTurns goal={goal} short className="text-ink-500" />
			</span>
			<span className={clsx("flex shrink-0 items-center gap-0.5", open && "h-7")}>
				{goal.status === "active" && (
					<IconButton title={t("pause")} onClick={() => void controlGoal("pause")}>
						<Pause className="size-3.5" />
					</IconButton>
				)}
				{(goal.status === "paused" || goal.status === "blocked") && (
					<IconButton title={t("resume")} hot onClick={() => void controlGoal("resume")}>
						<Play className="size-3.5" />
					</IconButton>
				)}
				{goal.status === "limit" && (
					<button type="button" onClick={() => void controlGoal("resume")} className="flex h-7 shrink-0 items-center gap-1 rounded-md bg-ember-500/12 px-2 text-ember-200 hover:bg-ember-500/20">
						<Play className="size-3.5" />
						{t("resumeMore", { n: Math.min(goal.maxTurns, GOAL_DEFAULT_TURNS) })}
					</button>
				)}
				{!done && (
					<IconButton title={t("edit")} onClick={() => setGoalCompose(editing ? null : "edit")}>
						<Pencil className="size-3.5" />
					</IconButton>
				)}
				{done ? (
					<IconButton title={t("dismiss")} onClick={() => void controlGoal("clear")}>
						<X className="size-3.5" />
					</IconButton>
				) : (
					<IconButton title={t("clear")} onClick={() => void controlGoal("clear")}>
						<Trash2 className="size-3.5" />
					</IconButton>
				)}
			</span>
		</div>
	);
}
