import clsx from "clsx";
import { Target } from "lucide-react";
import { haptic } from "../lib/haptics.ts";
import { defineMessages, useT } from "../lib/i18n.ts";
import { setGoalCompose, useStore } from "../lib/store.ts";

const M = defineMessages({
	zh: {
		goal: "目标",
		on: "下一条消息会作为目标，Agent 会自己一轮轮推进直到完成（点击关闭）",
		off: "把下一条消息设为目标，让 Agent 自己一轮轮推进直到完成",
		has: "这个对话已经有目标了；在输入框上方的目标栏里暂停、编辑或清除",
	},
	en: {
		goal: "Goal",
		on: "Your next message becomes the goal; the agent keeps working on it turn after turn until done (click to turn off)",
		off: "Make your next message a goal the agent works on by itself, turn after turn, until done",
		has: "This chat already has a goal; pause, edit or clear it in the goal row above the input",
	},
});

/** The composer's Goal switch, after the Codex desktop app: on, the message sent next becomes the conversation's goal. */
export function GoalToggle({ compact = false }: { compact?: boolean }) {
	const t = useT(M);
	const sessionId = useStore((s) => s.session?.id ?? null);
	const hasGoal = useStore((s) => !!s.session?.goal && s.session.goal.status !== "complete");
	const on = useStore((s) => s.goalCompose?.mode === "new" && s.goalCompose.sessionId === sessionId);
	const lit = on || hasGoal;
	return (
		<button
			type="button"
			disabled={hasGoal}
			aria-pressed={lit}
			onClick={() => {
				haptic("tap");
				setGoalCompose(on ? null : "new");
			}}
			title={hasGoal ? t("has") : on ? t("on") : t("off")}
			className={clsx(
				"tap-press flex h-7 shrink-0 items-center gap-1.5 rounded-full px-2.5 text-xs transition-colors disabled:cursor-default",
				lit ? "bg-ember-500/12 text-ember-300 ring-1 ring-ember-500/45" : "text-ink-400 hover:bg-ink-800 hover:text-ink-100",
			)}
		>
			<Target className="size-3.5" />
			<span className={compact ? undefined : "@max-[40rem]:hidden"}>{t("goal")}</span>
		</button>
	);
}
