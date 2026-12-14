import clsx from "clsx";
import { Check, ChevronRight, Copy, FileText, Forward, LoaderCircle, MessageSquareReply, RotateCcw, Trash2, Undo2 } from "lucide-react";
import { useState } from "react";
import { useT } from "../../lib/i18n.ts";
import { copyToClipboard } from "../../lib/clipboard.ts";
import { openFile, openSession } from "../../lib/store.ts";
import { Markdown } from "../Markdown.tsx";
import { FileScope } from "../FileDownloadButton.tsx";
import { groupFileScope } from "./fileScope.ts";
import { Badge } from "../ui.tsx";
import { type ActiveTurn, type Bot, botById, type GroupAccess, type GroupMessage, type Proposal, type Task } from "./api.ts";
import { BlockedCard } from "./BlockedCard.tsx";
import { BotFaces, BotTile } from "./BotTile.tsx";
import { ProposalCard, TaskCard } from "./Cards.tsx";
import { C } from "./copy.ts";
import { S } from "./copy-solo.ts";
import { M } from "./messages.ts";
import { toolKey, W } from "./words.ts";

const time = (at: number) => new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
/** A member's next message within this long joins the previous one under the same face. */
const RUN_MS = 5 * 60_000;
/** Replies longer than this fold to the author's summary (when it wrote one). */
export const FOLD_AT = 300;

/** Whether `m` carries on a run of messages by the same member (no new face and name). */
export function continues(m: GroupMessage, prev: GroupMessage | undefined): boolean {
	if (!prev || m.from.kind !== "bot" || prev.from.kind !== "bot") return false;
	return m.from.botId === prev.from.botId && m.at - prev.at < RUN_MS && m.threadRoot === prev.threadRoot && !m.taskId && !m.proposalId && !prev.taskId && !prev.proposalId;
}

/** The user's words with @mentions of members set off. */
export function Mentioned({ text, bots, onUser }: { text: string; bots: Bot[]; onUser?: boolean }) {
	const names = bots.map((b) => b.name).sort((a, b) => b.length - a.length);
	if (!names.length || !text.includes("@")) return <>{text}</>;
	const escaped = names.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
	const parts = text.split(new RegExp(`(@(?:${[...escaped, "所有人", "all"].join("|")}))`, "i"));
	return (
		<>
			{parts.map((p, i) =>
				i % 2 === 1 ? (
					<span key={i} className={clsx("rounded-[5px] px-1.5 font-medium", onUser ? "bg-[rgb(var(--hair)/0.1)] text-ink-100" : "bg-ember-500/12 text-ember-300")}>
						{p}
					</span>
				) : (
					p
				),
			)}
		</>
	);
}

export interface ThreadInfo {
	count: number;
	participants: Bot[];
}

export interface MessageRowProps {
	groupId: string;
	/** The group folder, so changed files can be opened in the viewer. */
	dir?: string;
	m: GroupMessage;
	prev?: GroupMessage;
	bots: Bot[];
	tasks: Task[];
	proposals: Proposal[];
	/** Replies under this message (main stream only). */
	thread?: ThreadInfo;
	/** The thread this row is open in, so its chip is lit. */
	openRoot?: number;
	/** Arrived while the page was open: rises into place like in the chat. */
	fresh?: boolean;
	onForward?: () => void;
	onReply?: () => void;
	/** Send the words again (the user's own message, or the question behind a failed reply). */
	onResend?: () => void;
	/** Take the message out of the record. */
	onRecall?: () => void;
	onOpenThread?: () => void;
	/** For refusal notices: the group's access and what to do about it. */
	access?: { level: GroupAccess; onRetry: (level: GroupAccess) => Promise<void>; onOpen: () => void };
}

/** One message: the user's bubble, a member's words under its face, or a quiet line from the system. */
export function MessageRow({ groupId, dir, m, prev, bots, tasks, proposals, thread, openRoot, fresh, onForward, onReply, onResend, onRecall, onOpenThread, access }: MessageRowProps) {
	const t = useT(M);
	const so = useT(S);
	const c = useT(C);
	const [full, setFull] = useState(false);
	const [copied, setCopied] = useState(false);
	const copy = async () => {
		await copyToClipboard(m.text);
		setCopied(true);
		setTimeout(() => setCopied(false), 1200);
	};
	const task = m.taskId ? tasks.find((x) => x.id === m.taskId) : undefined;
	const proposal = m.proposalId ? proposals.find((x) => x.id === m.proposalId) : undefined;

	if (m.from.kind === "system" && m.blocked && access) {
		return (
			<div className={clsx(fresh && "animate-rise")}>
				<BlockedCard notice={m.blocked} bots={bots} access={access.level} onRetry={access.onRetry} onOpenAccess={access.onOpen} />
			</div>
		);
	}
	if (m.from.kind === "system") {
		return (
			<div className={clsx("my-3 flex items-center gap-3 text-xs", fresh && "animate-fade", m.status === "error" ? "text-rose-400" : "text-ink-500")}>
				<span className="h-px flex-1 bg-ink-800" />
				<span className="max-w-[80%] text-center">{m.text}</span>
				<span className="h-px flex-1 bg-ink-800" />
			</div>
		);
	}

	const actions = (
		<span className="flex items-center gap-0.5 opacity-0 group-hover/msg:opacity-100 focus-within:opacity-100 max-md:opacity-100">
			{onReply && (
				<button type="button" onClick={onReply} title={c("replyAction")} aria-label={c("replyAction")} className="rounded-md p-1 text-ink-500 hover:bg-ink-800 hover:text-ink-200">
					<MessageSquareReply className="size-3.5" />
				</button>
			)}
			<button type="button" onClick={() => void copy()} title={copied ? c("copiedDone") : c("copyAction")} aria-label={c("copyAction")} className="rounded-md p-1 text-ink-500 hover:bg-ink-800 hover:text-ink-200">
				{copied ? <Check className="size-3.5 text-moss-400" /> : <Copy className="size-3.5" />}
			</button>
			{onResend && (
				<button type="button" onClick={onResend} title={m.from.kind === "user" ? c("resendAction") : c("retryAction")} aria-label={c("resendAction")} className="rounded-md p-1 text-ink-500 hover:bg-ink-800 hover:text-ink-200">
					<RotateCcw className="size-3.5" />
				</button>
			)}
			{onForward && (
				<button type="button" onClick={onForward} title={t("forward")} aria-label={t("forward")} className="rounded-md p-1 text-ink-500 hover:bg-ink-800 hover:text-ink-200">
					<Forward className="size-3.5" />
				</button>
			)}
			{onRecall && (
				<button type="button" onClick={onRecall} title={m.from.kind === "user" ? c("recallAction") : c("deleteMsgAction")} aria-label={c("recallAction")} className="rounded-md p-1 text-ink-500 hover:bg-ink-800 hover:text-rose-400">
					{m.from.kind === "user" ? <Undo2 className="size-3.5" /> : <Trash2 className="size-3.5" />}
				</button>
			)}
		</span>
	);

	const chip = thread && thread.count > 0 && (
		<button
			type="button"
			onClick={onOpenThread}
			className={clsx("mt-1 inline-flex h-7 items-center gap-2 rounded-lg border pr-2.5 pl-1.5 text-xs text-ember-300 transition-colors hover:border-ember-500/20 hover:bg-ember-500/10", openRoot === m.seq ? "border-ember-500/20 bg-ember-500/10" : "border-transparent")}
		>
			<BotFaces bots={thread.participants} max={3} size="xs" />
			{c("repliesN", { n: thread.count })}
			<ChevronRight className="size-3 text-ink-500" />
		</button>
	);

	if (m.from.kind === "user" && !task) {
		return (
			<div className={clsx("group/msg my-3 flex flex-col items-end", fresh && "animate-rise")}>
				<div className="flex max-w-full items-center justify-end gap-1">
					{actions}
					<div className="min-w-0 max-w-[85%] rounded-[18px] rounded-br-md bg-ink-800 px-4 py-2.5 text-base whitespace-pre-wrap text-ink-100 [overflow-wrap:anywhere]">
						<Mentioned text={m.text} bots={bots} onUser />
					</div>
				</div>
				{chip}
			</div>
		);
	}

	const speaker = m.from.kind === "bot" ? botById(bots, m.from.botId) : undefined;
	// When a member asks another member to carry on, say so in one quiet line.
	const handoffs = m.from.kind === "bot" ? (m.mentions ?? []).filter((id) => m.from.kind === "bot" && id !== m.from.botId).map((id) => botById(bots, id)).filter((b): b is Bot => Boolean(b)) : [];
	const cont = continues(m, prev);
	const folded = !full && Boolean(m.summary) && m.text.length > FOLD_AT;
	return (
		<div className={clsx("group/msg flex gap-3", cont ? "pt-0.5" : "pt-3", fresh && "animate-rise")}>
			<div className="w-8 shrink-0">{!cont && (m.from.kind === "bot" ? <BotTile bot={speaker} size="lg" badge={false} /> : null)}</div>
			<div className="relative min-w-0 flex-1">
				{cont && <span className="absolute top-0 right-0">{actions}</span>}
				{!cont && (
					<div className="mb-0.5 flex h-5 items-center gap-2">
						<span className="text-sm font-semibold text-ink-100">{m.from.kind === "user" ? c("taskYou") : (speaker?.name ?? t("removedBot"))}</span>
						<span className="text-xs text-ink-500">{time(m.at)}</span>
						{m.status === "aborted" && <Badge>{t("aborted")}</Badge>}
						{m.status === "error" && <Badge tone="rose">{t("failed")}</Badge>}
						<span className="ml-auto flex items-center gap-1">
							{actions}
							{m.sessionId && (
								<button type="button" onClick={() => void openSession(m.sessionId as string)} className="inline-flex items-center gap-0.5 text-xs text-ink-500 hover:text-ink-200">
									{t("process")}
									<ChevronRight className="size-3" />
								</button>
							)}
						</span>
					</div>
				)}
				{task ? (
					<TaskCard groupId={groupId} task={task} bots={bots} />
				) : proposal ? (
					<ProposalCard groupId={groupId} proposal={proposal} bots={bots} />
				) : (
					<>
						<div className={clsx("text-base text-ink-100", m.status === "error" && "text-rose-400")}>{folded ? <p>{m.summary}</p> : <FileScope.Provider value={dir ? groupFileScope(groupId, dir) : null}><Markdown text={m.text} /></FileScope.Provider>}</div>
						{m.summary && m.text.length > FOLD_AT && (
							<button type="button" onClick={() => setFull((v) => !v)} className="mt-0.5 inline-flex items-center gap-1 text-xs text-ink-500 hover:text-ink-200">
								{full ? c("collapse") : c("showFull", { n: m.text.length })}
							</button>
						)}
					</>
				)}
				{m.files && m.files.length > 0 && (
					<div className="mt-1.5">
						<div className="mb-1 text-xs text-ink-500">{c("filesChanged", { n: m.files.length })}</div>
						<div className="flex flex-wrap gap-2">
							{m.files.map((f) => (
								<button key={f} type="button" title={f} disabled={!dir} onClick={() => dir && openFile(`${dir.replace(/[\/]+$/, "")}/${f}`, dir)} className="flex max-w-60 items-center gap-2 rounded-lg border border-ink-700 bg-ink-900 px-2.5 py-1.5 text-xs text-ink-200 hover:border-ink-500 enabled:cursor-pointer">
									<FileText className="size-4 shrink-0 text-ember-300" />
									<span className="truncate">{f}</span>
								</button>
							))}
						</div>
					</div>
				)}
				{m.from.kind === "bot" && handoffs.length > 0 && (
					<div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-500">
						{handoffs.map((b) => (
							<span key={b.id} className="inline-flex items-center gap-1.5">
								{speaker && <BotTile bot={speaker} size="xs" badge={false} />}
								<ChevronRight className="size-3" />
								<BotTile bot={b} size="xs" badge={false} />
								<span>
									{b.name} {"·"} {so("handoff", { to: b.name })}
								</span>
							</span>
						))}
					</div>
				)}
				{chip}
			</div>
		</div>
	);
}

/** A member who is talking right now: its face with a ring, a spinner, and what it is doing in plain words. */
export function Working({ turn, queue, bots }: { turn: ActiveTurn; queue: string[]; bots: Bot[] }) {
	const w = useT(W);
	const t = useT(M);
	const bot = botById(bots, turn.botId);
	const next = queue.map((id) => botById(bots, id)?.name).filter(Boolean);
	const tool = turn.draft?.tool;
	const doing = tool ? (toolKey(tool) === "other" ? w("other", { tool }) : w(toolKey(tool))) : w("think", { name: bot?.name ?? "…" });
	return (
		<div className="animate-fade pt-3">
			<div className="flex items-center gap-3">
				<BotTile bot={bot} size="lg" live badge={false} />
				<span className="flex min-w-0 items-center gap-2 text-sm text-ink-400">
					<LoaderCircle className="size-3.5 shrink-0 animate-spin text-ember-400" />
					<span className="truncate">{tool ? <><b className="font-medium text-ink-200">{bot?.name}</b> {doing}</> : doing}</span>
				</span>
				{next.length > 0 && <span className="ml-auto shrink-0 text-xs text-ink-500">{t("waiting", { names: next.join("、") })}</span>}
			</div>
			{turn.draft?.text.trim() && (
				<div className="mt-1 ml-11 text-base text-ink-100">
					<Markdown text={turn.draft.text} live />
				</div>
			)}
		</div>
	);
}

/** The round has started but nobody is writing yet (the first member is being woken): say so at once instead of leaving the page silent. */
export function Preparing({ queue, bots }: { queue: string[]; bots: Bot[] }) {
	const c = useT(C);
	const bot = botById(bots, queue[0] ?? "");
	return (
		<div className="animate-fade pt-3">
			<div className="flex items-center gap-3">
				{bot ? <BotTile bot={bot} size="lg" live badge={false} /> : <span className="size-8 shrink-0" />}
				<span className="flex min-w-0 items-center gap-2 text-sm text-ink-400">
					<span className="typing-dots" aria-hidden>
						<i />
						<i />
						<i />
					</span>
					<span className="truncate">{bot ? c("preparing", { name: bot.name }) : c("preparingAny")}</span>
				</span>
			</div>
		</div>
	);
}
