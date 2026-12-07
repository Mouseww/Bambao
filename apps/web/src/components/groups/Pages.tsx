import clsx from "clsx";
import { ClipboardList, FolderOpen, MessageSquareReply, Plus } from "lucide-react";
import { useEffect, useState } from "react";
import { useT } from "../../lib/i18n.ts";
import { call, toast } from "../../lib/store.ts";
import { FolderView } from "../FolderView.tsx";
import { Markdown } from "../Markdown.tsx";
import { Button, Dialog, Empty, Field, Input, Select, Textarea } from "../ui.tsx";
import { type Bot, groupsApi, type Task, type ThreadSummary, useGroupsData } from "./api.ts";
import { BotFaces } from "./BotTile.tsx";
import { Person, StatusPill, taskActions } from "./Cards.tsx";
import { C } from "./copy.ts";
import { M } from "./messages.ts";

interface ChipsProps<T extends string> {
	value: T;
	onChange: (v: T) => void;
	items: { key: T; label: string }[];
}

function Chips<T extends string>({ value, onChange, items }: ChipsProps<T>) {
	return (
		<div className="mb-3.5 flex items-center gap-1.5">
			{items.map((i) => (
				<button
					key={i.key}
					type="button"
					onClick={() => onChange(i.key)}
					className={clsx("h-6.5 rounded-full px-3 text-xs transition-colors", value === i.key ? "bg-ink-800 text-ink-100" : "border border-ink-700 text-ink-400 hover:text-ink-200")}
				>
					{i.label}
				</button>
			))}
		</div>
	);
}

const TH = "border-b hairline px-2.5 py-2 text-left font-mono text-xs font-medium tracking-wider text-ink-500 uppercase";
const TD = "border-b border-[rgb(var(--hair)/0.05)] px-2.5 py-2.5 align-middle text-sm text-ink-200";

const STATE_TONE: Record<ThreadSummary["state"], string> = {
	running: "bg-ember-500/12 text-ember-400",
	ask: "bg-amber-500/14 text-amber-300",
	idle: "bg-ink-800 text-ink-400",
};

interface ThreadsPageProps {
	groupId: string;
	bots: Bot[];
	onOpen: (root: number) => void;
}

/** Every thread of the group with who is in it and what state it is in. */
export function ThreadsPage({ groupId, bots, onOpen }: ThreadsPageProps) {
	const c = useT(C);
	const { data } = useGroupsData(() => groupsApi.threads(groupId), [groupId]);
	const [filter, setFilter] = useState<"all" | "ask" | "running">("all");
	const all = data?.threads ?? [];
	const shown = all.filter((x) => filter === "all" || x.state === filter);
	const label = (s: ThreadSummary["state"]) => (s === "running" ? c("stateRunning") : s === "ask" ? c("stateAsk") : c("stateIdle"));
	return (
		<div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
			<div className="mx-auto max-w-4xl">
				{data && all.length === 0 ? (
					<Empty icon={<MessageSquareReply className="size-5" />} title={c("noThreads")} />
				) : (
					<>
						<Chips
							value={filter}
							onChange={setFilter}
							items={[
								{ key: "all", label: c("filterAll", { n: all.length }) },
								{ key: "ask", label: c("filterAsk", { n: all.filter((x) => x.state === "ask").length }) },
								{ key: "running", label: c("filterRunning", { n: all.filter((x) => x.state === "running").length }) },
							]}
						/>
						<table className="w-full border-collapse">
							<thead>
								<tr>
									<th className={TH}>{c("colTopic")}</th>
									<th className={TH}>{c("colParticipants")}</th>
									<th className={TH}>{c("colReplies")}</th>
									<th className={TH}>{c("colState")}</th>
								</tr>
							</thead>
							<tbody>
								{shown.map((x) => (
									<tr key={x.root} onClick={() => onOpen(x.root)} className="cursor-pointer hover:bg-[rgb(var(--hair)/0.03)]">
										<td className={clsx(TD, "max-w-80 truncate")}>{x.title}</td>
										<td className={TD}>
											<BotFaces bots={x.participants.map((id) => bots.find((b) => b.id === id)).filter((b): b is Bot => Boolean(b))} size="sm" />
										</td>
										<td className={TD}>{x.replyCount}</td>
										<td className={TD}>
											<span className={clsx("inline-flex h-5 items-center gap-1.5 rounded-full px-2 text-xs", STATE_TONE[x.state])}>
												<span className="size-1.5 rounded-full bg-current" />
												{label(x.state)}
											</span>
										</td>
									</tr>
								))}
							</tbody>
						</table>
					</>
				)}
			</div>
		</div>
	);
}

interface NewTaskProps {
	groupId: string;
	members: Bot[];
	onClose: () => void;
}

/** Hand a piece of work to a member (or leave it open), optionally with a reviewer. */
function NewTask({ groupId, members, onClose }: NewTaskProps) {
	const c = useT(C);
	const t = useT(M);
	const [title, setTitle] = useState("");
	const [goal, setGoal] = useState("");
	const [assignee, setAssignee] = useState("");
	const [reviewer, setReviewer] = useState("");
	const [busy, setBusy] = useState(false);
	const create = async () => {
		if (busy || !title.trim()) return;
		setBusy(true);
		const r = await groupsApi.createTask(groupId, { title, goal, ...(assignee ? { assignee } : {}), ...(reviewer ? { reviewer } : {}) });
		setBusy(false);
		if (!r) return toast(t("failedAction"), "error");
		onClose();
	};
	return (
		<Dialog title={c("taskNew")} onClose={onClose}>
			<div className="space-y-3">
				<Field label={c("taskTitle")}>
					<Input value={title} maxLength={80} onChange={(e) => setTitle(e.target.value)} autoFocus />
				</Field>
				<Field label={c("taskGoal")}>
					<Textarea rows={3} value={goal} maxLength={1000} onChange={(e) => setGoal(e.target.value)} />
				</Field>
				<div className="grid grid-cols-2 gap-3">
					<Field label={c("taskAssignee")}>
						<Select value={assignee} onChange={(e) => setAssignee(e.target.value)}>
							<option value="">{c("taskAssigneeNone")}</option>
							{members.map((b) => (
								<option key={b.id} value={b.id}>
									{b.name}
								</option>
							))}
						</Select>
					</Field>
					<Field label={c("taskReviewer")}>
						<Select value={reviewer} onChange={(e) => setReviewer(e.target.value)}>
							<option value="">{c("taskNone")}</option>
							<option value="user">{c("taskYou")}</option>
							{members.map((b) => (
								<option key={b.id} value={b.id}>
									{b.name}
								</option>
							))}
						</Select>
					</Field>
				</div>
				<div className="flex justify-end gap-2">
					<Button onClick={onClose}>{t("cancel")}</Button>
					<Button variant="primary" disabled={busy || !title.trim()} onClick={() => void create()}>
						{c("taskCreate")}
					</Button>
				</div>
			</div>
		</Dialog>
	);
}

interface TasksPageProps {
	groupId: string;
	tasks: Task[];
	bots: Bot[];
	members: Bot[];
}

type TaskFilter = "all" | "review" | "doing" | "done";

const inFilter = (x: Task, f: TaskFilter): boolean => {
	if (f === "all") return true;
	if (f === "review") return x.status === "review";
	if (f === "done") return x.status === "done";
	return x.status === "doing" || x.status === "open" || x.status === "blocked";
};

/** The group's tasks: who has what, who checks it, where it stands. */
export function TasksPage({ groupId, tasks, bots, members }: TasksPageProps) {
	const c = useT(C);
	const t = useT(M);
	const [filter, setFilter] = useState<TaskFilter>("all");
	const [creating, setCreating] = useState(false);
	const shown = tasks.filter((x) => inFilter(x, filter));
	const move = async (task: Task, status: Task["status"]) => {
		const r = await groupsApi.updateTask(groupId, task.id, { status });
		if (!r) toast(t("failedAction"), "error");
	};
	return (
		<div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
			<div className="mx-auto max-w-4xl">
				<div className="flex items-start">
					<Chips
						value={filter}
						onChange={setFilter}
						items={[
							{ key: "all", label: c("filterAll", { n: tasks.length }) },
							{ key: "review", label: `${c("sReview")} ${tasks.filter((x) => x.status === "review").length}` },
							{ key: "doing", label: c("sDoing") },
							{ key: "done", label: c("sDone") },
						]}
					/>
					<span className="flex-1" />
					<Button variant="primary" className="h-7 px-3 text-xs" onClick={() => setCreating(true)}>
						<Plus className="size-3.5" />
						{c("taskNew")}
					</Button>
				</div>
				{tasks.length === 0 ? (
					<Empty icon={<ClipboardList className="size-5" />} title={c("noTasks")} />
				) : (
					<table className="w-full border-collapse">
						<thead>
							<tr>
								<th className={TH}>{c("colTask")}</th>
								<th className={TH}>{c("colAssignee")}</th>
								<th className={TH}>{c("colReviewer")}</th>
								<th className={TH}>{c("colState")}</th>
								<th className={TH}>{c("colOutputs")}</th>
								<th className={TH} />
							</tr>
						</thead>
						<tbody>
							{shown.map((x) => (
								<tr key={x.id} className="hover:bg-[rgb(var(--hair)/0.03)]">
									<td className={clsx(TD, "max-w-72")}>
										<div className="truncate">{x.title}</div>
										{x.note && <div className="truncate text-xs text-ink-500">{x.note}</div>}
									</td>
									<td className={TD}>
										<Person id={x.assignee} bots={bots} />
									</td>
									<td className={TD}>
										{x.reviewer ? x.reviewer.kind === "user" ? <span className="text-ink-300">{c("taskYou")}</span> : <Person id={x.reviewer.botId} bots={bots} /> : <span className="text-ink-500">{c("taskNone")}</span>}
									</td>
									<td className={TD}>
										<StatusPill status={x.status} />
									</td>
									<td className={TD}>
										{x.outputs.slice(0, 2).map((o) => (
											<code key={o} className="mr-1 rounded bg-ink-850 px-1.5 py-0.5 font-mono text-xs text-ink-300">
												{o}
											</code>
										))}
									</td>
									<td className={clsx(TD, "text-right whitespace-nowrap")}>
										{taskActions(x)
											.slice(0, 2)
											.map((a) => (
												<button key={a.label} type="button" onClick={() => void move(x, a.status)} className="ml-1 rounded-md px-2 py-1 text-xs text-ink-400 hover:bg-ink-800 hover:text-ink-100">
													{c(a.label)}
												</button>
											))}
									</td>
								</tr>
							))}
						</tbody>
					</table>
				)}
			</div>
			{creating && <NewTask groupId={groupId} members={members} onClose={() => setCreating(false)} />}
		</div>
	);
}

interface FilesPageProps {
	groupId: string;
	dir: string;
	/** Changes when files may have changed, to re-read the README. */
	refreshKey: number;
}

/** The group folder: README.md as the front door, then the files themselves. */
export function FilesPage({ groupId, dir, refreshKey }: FilesPageProps) {
	const c = useT(C);
	const [readme, setReadme] = useState("");
	useEffect(() => {
		let live = true;
		void groupsApi.readme(groupId).then((r) => {
			if (live) setReadme(r?.text ?? "");
		});
		return () => {
			live = false;
		};
	}, [groupId, refreshKey]);
	return (
		<div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
			<div className="mx-auto max-w-4xl space-y-4">
				{readme ? (
					<div className="rounded-[14px] border border-[rgb(var(--hair)/0.12)] bg-ink-900 px-5 py-4 text-base text-ink-200">
						<Markdown text={readme} />
					</div>
				) : (
					<p className="rounded-xl border border-dashed border-ink-700 px-4 py-3 text-sm text-ink-500">{c("noReadme")}</p>
				)}
				<FolderView cwd={dir} />
				<div className="flex justify-end">
					<Button variant="ghost" onClick={() => void call((cl) => cl.rpc("system.openIn", { app: "files", path: dir }))}>
						<FolderOpen className="size-3.5" />
						{c("openFiles")}
					</Button>
				</div>
			</div>
		</div>
	);
}
