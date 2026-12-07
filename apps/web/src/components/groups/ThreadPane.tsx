import { X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useT } from "../../lib/i18n.ts";
import { type Bot, type GroupMessage, groupsApi, type Proposal, type RunningState, type Task } from "./api.ts";
import { Composer } from "./Composer.tsx";
import { C } from "./copy.ts";
import { MessageRow, Preparing, Working } from "./MessageRow.tsx";
import { lastSpeaker, threadMessages } from "./thread-utils.ts";

interface ThreadPaneProps {
	groupId: string;
	dir: string;
	root: number;
	/** Messages the page already holds (a window of the recent ones). */
	loaded: GroupMessage[];
	bots: Bot[];
	members: Bot[];
	tasks: Task[];
	proposals: Proposal[];
	running: RunningState | null;
	onClose: () => void;
	onForward: (m: GroupMessage) => void;
	onResend: (m: GroupMessage) => void;
	onRecall: (m: GroupMessage) => void;
}

/** One thread beside the stream: the message it hangs on, the replies, and a box that carries on with whoever spoke last. */
export function ThreadPane({ groupId, dir, root, loaded, bots, members, tasks, proposals, running, onClose, onForward, onResend, onRecall }: ThreadPaneProps) {
	const c = useT(C);
	const fromLoaded = threadMessages(loaded, root);
	const haveRoot = fromLoaded.some((m) => m.seq === root);
	// A thread older than the window the page holds is read in full from the plugin.
	const [fetched, setFetched] = useState<GroupMessage[]>([]);
	useEffect(() => {
		if (haveRoot) return;
		let live = true;
		void groupsApi.thread(groupId, root).then((r) => live && r && setFetched(r.messages));
		return () => {
			live = false;
		};
	}, [groupId, root, haveRoot, loaded.length]);
	const list = haveRoot ? fromLoaded : fetched;
	const head = list.find((m) => m.seq === root);
	const replies = list.filter((m) => m.seq !== root);
	const turns = (running?.active ?? []).filter((a) => a.threadRoot === root);

	const scroller = useRef<HTMLDivElement>(null);
	useEffect(() => {
		const el = scroller.current;
		if (el) el.scrollTop = el.scrollHeight;
	}, [list.length, turns.length, turns.map((a) => a.draft?.text).join("")]);

	return (
		<aside className="flex h-full w-[400px] shrink-0 flex-col border-l hairline max-lg:absolute max-lg:inset-y-0 max-lg:right-0 max-lg:z-20 max-lg:w-full max-lg:bg-ink-950">
			<header className="flex h-12 shrink-0 items-center gap-2 border-b hairline pr-2 pl-4">
				<span className="text-sm font-semibold text-ink-100">{c("threadTitle")}</span>
				<span className="min-w-0 flex-1 truncate text-xs text-ink-500">{head ? (head.summary ?? head.text).replace(/\s+/g, " ").slice(0, 40) : ""}</span>
				<button type="button" onClick={onClose} aria-label={c("closeThread")} title={c("closeThread")} className="rounded-md p-1.5 text-ink-400 hover:bg-ink-800 hover:text-ink-100">
					<X className="size-4" />
				</button>
			</header>
			<div ref={scroller} className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
				{head && <MessageRow groupId={groupId} dir={dir} m={head} bots={bots} tasks={tasks} proposals={proposals} onForward={() => onForward(head)} onRecall={running || head.taskId || head.proposalId || replies.length > 0 ? undefined : () => onRecall(head)} />}
				<div className="my-3 flex items-center gap-3 text-xs text-ink-500">
					<span>{c("threadRepliesN", { n: replies.length })}</span>
					<span className="h-px flex-1 bg-ink-800" />
				</div>
				{replies.map((m, i) => (
					<MessageRow key={m.id} groupId={groupId} dir={dir} m={m} prev={replies[i - 1]} bots={bots} tasks={tasks} proposals={proposals} onForward={m.from.kind === "system" ? undefined : () => onForward(m)} onResend={!running && (m.from.kind === "user" || m.status === "error" || m.status === "aborted") && m.from.kind !== "system" ? () => onResend(m) : undefined} onRecall={m.from.kind === "system" || m.taskId || m.proposalId || running ? undefined : () => onRecall(m)} />
				))}
				{running?.pending && running.threadRoot === root && turns.length === 0 && <Preparing queue={running.queue} bots={bots} />}
				{turns.map((a) => (
					<Working key={a.botId} turn={a} queue={[]} bots={bots} />
				))}
			</div>
			<Composer groupId={groupId} members={members} running={turns.length > 0} placeholder={c("composerThread")} threadRoot={root} replyTo={lastSpeaker(list, bots)} compact />
		</aside>
	);
}
