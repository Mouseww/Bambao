import clsx from "clsx";
import { ClipboardList, ShieldCheck } from "lucide-react";
import { useState } from "react";
import { useT } from "../../lib/i18n.ts";
import { toast } from "../../lib/store.ts";
import { Button } from "../ui.tsx";
import { type Actor, type Bot, botById, groupsApi, type Proposal, type Task, type TaskStatus } from "./api.ts";
import { BotTile, RUNTIME_LABEL } from "./BotTile.tsx";
import { C } from "./copy.ts";
import { M } from "./messages.ts";

type Tr = ReturnType<typeof useT<keyof typeof C.zh>>;

const STATUS_KEY = { open: "sOpen", doing: "sDoing", blocked: "sBlocked", review: "sReview", done: "sDone", cancelled: "sCancelled" } as const;
const STATUS_TONE: Record<TaskStatus, string> = {
	open: "bg-ink-800 text-ink-300",
	doing: "bg-ember-500/12 text-ember-400",
	blocked: "bg-ink-800 text-ink-300",
	review: "bg-amber-500/14 text-amber-300",
	done: "bg-moss-400/12 text-moss-400",
	cancelled: "bg-ink-800 text-ink-500",
};

/** The task's state as a small dotted pill. */
export function StatusPill({ status }: { status: TaskStatus }) {
	const t = useT(C);
	return (
		<span className={clsx("inline-flex h-5 shrink-0 items-center gap-1.5 rounded-full px-2 text-xs whitespace-nowrap", STATUS_TONE[status])}>
			<span className="size-1.5 rounded-full bg-current" />
			{t(STATUS_KEY[status])}
		</span>
	);
}

export function actorName(a: Actor | undefined, bots: readonly Bot[], t: Tr): string {
	if (!a) return t("taskNone");
	return a.kind === "user" ? t("taskYou") : (botById(bots, a.botId)?.name ?? t("removedNote"));
}

/** Who a task is with, as a face and a name. */
export function Person({ id, bots }: { id: string | undefined; bots: readonly Bot[] }) {
	const t = useT(C);
	if (!id) return <span className="text-ink-500">{t("taskNone")}</span>;
	const b = botById(bots, id);
	return (
		<span className="inline-flex items-center gap-1.5 text-ink-300">
			<BotTile bot={b} size="sm" badge={false} />
			{b?.name ?? t("removedNote")}
		</span>
	);
}

/** What the user can do to a task from its card. */
export function taskActions(task: Task): { label: "taskMarkDone" | "taskSendBack" | "taskCancel" | "taskReopen"; status: TaskStatus; primary?: boolean }[] {
	const out: { label: "taskMarkDone" | "taskSendBack" | "taskCancel" | "taskReopen"; status: TaskStatus; primary?: boolean }[] = [];
	if (task.status === "done" || task.status === "cancelled") return [{ label: "taskReopen", status: "open" }];
	const userMayClose = !task.reviewer || task.reviewer.kind === "user";
	if (userMayClose) out.push({ label: "taskMarkDone", status: "done", primary: task.status === "review" });
	if (task.status === "review") out.push({ label: "taskSendBack", status: "doing" });
	out.push({ label: "taskCancel", status: "cancelled" });
	return out;
}

/** A task as it stands right now, riding on the message that handed it out. */
export function TaskCard({ groupId, task, bots }: { groupId: string; task: Task; bots: Bot[] }) {
	const t = useT(C);
	const tm = useT(M);
	const [busy, setBusy] = useState(false);
	const move = async (status: TaskStatus) => {
		setBusy(true);
		const r = await groupsApi.updateTask(groupId, task.id, { status });
		setBusy(false);
		if (!r) toast(tm("failedAction"), "error");
	};
	return (
		<div className="my-1 max-w-xl rounded-[14px] border border-[rgb(var(--hair)/0.12)] bg-ink-900 px-4 py-3.5">
			<div className="flex items-start gap-2">
				<ClipboardList className="mt-0.5 size-4 shrink-0 text-ink-400" />
				<span className="min-w-0 flex-1 text-base leading-snug font-semibold text-ink-100">{task.title}</span>
				<StatusPill status={task.status} />
			</div>
			<dl className="mt-2.5 grid grid-cols-[4rem_1fr] items-center gap-x-3 gap-y-1.5 text-sm">
				{task.goal && (
					<>
						<dt className="text-xs text-ink-500">{t("taskGoal")}</dt>
						<dd className="text-ink-300">{task.goal}</dd>
					</>
				)}
				<dt className="text-xs text-ink-500">{t("taskAssignee")}</dt>
				<dd>{task.assignee ? <Person id={task.assignee} bots={bots} /> : <span className="text-ink-500">{t("taskAssigneeNone")}</span>}</dd>
				{task.reviewer && (
					<>
						<dt className="text-xs text-ink-500">{t("taskReviewer")}</dt>
						<dd className="text-ink-300">{task.reviewer.kind === "user" ? t("taskYou") : <Person id={task.reviewer.botId} bots={bots} />}</dd>
					</>
				)}
				{task.note && (
					<>
						<dt className="text-xs text-ink-500">{t("taskNote")}</dt>
						<dd className="text-ink-300">{task.note}</dd>
					</>
				)}
				{task.outputs.length > 0 && (
					<>
						<dt className="text-xs text-ink-500">{t("colOutputs")}</dt>
						<dd className="flex flex-wrap gap-1.5">
							{task.outputs.map((o) => (
								<code key={o} className="rounded bg-ink-850 px-1.5 py-0.5 font-mono text-xs text-ink-300">
									{o}
								</code>
							))}
						</dd>
					</>
				)}
				{task.result && (
					<>
						<dt className="text-xs text-ink-500">{t("taskResult")}</dt>
						<dd className="text-ink-300">{task.result}</dd>
					</>
				)}
			</dl>
			<div className="mt-3 flex flex-wrap gap-2">
				{taskActions(task).map((a) => (
					<Button key={a.label} variant={a.primary ? "primary" : "outline"} disabled={busy} className="h-7 px-3 text-xs" onClick={() => void move(a.status)}>
						{t(a.label)}
					</Button>
				))}
			</div>
		</div>
	);
}

/** A member's request to add a new member; only the user can answer it. */
export function ProposalCard({ groupId, proposal, bots }: { groupId: string; proposal: Proposal; bots: Bot[] }) {
	const t = useT(C);
	const tm = useT(M);
	const [open, setOpen] = useState(false);
	const [busy, setBusy] = useState(false);
	const by = botById(bots, proposal.by);
	const decide = async (allow: boolean) => {
		setBusy(true);
		const r = await groupsApi.decideProposal(groupId, proposal.id, allow);
		setBusy(false);
		if (!r) toast(tm("failedAction"), "error");
	};
	const preview = { name: proposal.name, runtime: proposal.runtime };
	return (
		<div className="my-1 max-w-xl rounded-[14px] border border-[rgb(var(--hair)/0.12)] bg-ink-900 px-4 py-3.5">
			<div className="flex items-center gap-2 text-base font-semibold text-ink-100">
				<ShieldCheck className="size-4 text-ink-400" />
				{t("proposeTitle", { name: by?.name ?? t("removedNote") })}
			</div>
			<div className="mt-3 flex items-center gap-3">
				<BotTile bot={preview} size="xl" />
				<div className="min-w-0">
					<div className="flex items-baseline gap-2">
						<span className="text-base font-semibold text-ink-100">{proposal.name}</span>
						<span className="font-mono text-xs text-ink-500">{RUNTIME_LABEL[proposal.runtime ?? "pi"]}</span>
					</div>
					{proposal.intro && <div className="text-sm text-ink-400">{proposal.intro}</div>}
				</div>
			</div>
			<button type="button" onClick={() => setOpen((v) => !v)} className="mt-2.5 text-xs text-ink-500 hover:text-ink-200">
				{t("proposePersona")} {open ? "▾" : "▸"}
			</button>
			{open && <p className="mt-1 rounded-lg bg-ink-850 px-3 py-2 text-sm whitespace-pre-wrap text-ink-300">{proposal.persona}</p>}
			{proposal.status === "pending" ? (
				<>
					<div className="mt-3 flex gap-2">
						<Button variant="primary" disabled={busy} className="h-7 px-3 text-xs" onClick={() => void decide(true)}>
							{t("proposeAllow")}
						</Button>
						<Button variant="outline" disabled={busy} className="h-7 px-3 text-xs" onClick={() => void decide(false)}>
							{t("proposeDeny")}
						</Button>
					</div>
					<p className="mt-2 text-xs text-ink-500">{t("proposeOnlyYou")}</p>
				</>
			) : (
				<p className={clsx("mt-3 text-sm", proposal.status === "allowed" ? "text-moss-400" : "text-ink-500")}>{proposal.status === "allowed" ? t("proposeAllowed") : t("proposeDenied")}</p>
			)}
		</div>
	);
}
