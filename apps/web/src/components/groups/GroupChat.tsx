import clsx from "clsx";
import { ArrowLeft, Ellipsis } from "lucide-react";
import { type MouseEvent, useEffect, useMemo, useRef, useState } from "react";
import { useT } from "../../lib/i18n.ts";
import { showContextMenu } from "../../lib/contextMenu.ts";
import { confirmDialog } from "../../lib/dialogs.ts";
import { toast } from "../../lib/store.ts";
import { Button, Dialog } from "../ui.tsx";
import { type Bot, botById, downloadText, type GroupAccess, type GroupDetail, type GroupMessage, groupsApi, type GroupSummary } from "./api.ts";
import { BotTile, GroupFace } from "./BotTile.tsx";
import { S } from "./copy-solo.ts";
import { DirectSettings, TrialBar, useSoloMenu } from "./SoloChat.tsx";
import { Composer } from "./Composer.tsx";
import { C } from "./copy.ts";
import { P } from "./copy-polish.ts";
import { FilesPage, filesSeenAt } from "./FilesPage.tsx";
import { SettingsPage } from "./GroupSettings.tsx";
import { MembersMenu } from "./MembersMenu.tsx";
import { M } from "./messages.ts";
import { MessageRow, Preparing, Working } from "./MessageRow.tsx";
import { TasksPage, ThreadsPage } from "./Pages.tsx";
import { mainStream, threadInfos } from "./thread-utils.ts";
import { ThreadPane } from "./ThreadPane.tsx";

interface GroupChatProps {
	detail: GroupDetail;
	bots: Bot[];
	groups: GroupSummary[];
	onBack?: () => void;
}

type Tab = "messages" | "threads" | "tasks" | "files" | "settings";

/** One conversation: header with tabs, the stream, an optional thread beside it, and the box to say something. */
export function GroupChat({ detail, bots, groups, onBack }: GroupChatProps) {
	const t = useT(M);
	const c = useT(C);
		const p = useT(P);
	const s = useT(S);
	const soloMenu = useSoloMenu();
	const { group, messages, running } = detail;
	const direct = group.kind === "direct";
	const members = useMemo(() => group.members.map((id) => botById(bots, id)).filter((b): b is Bot => Boolean(b)), [group.members, bots]);
		const [tab, setTab] = useState<Tab>("messages");
	const [drawer, setDrawer] = useState(false);
	const [forwarding, setForwarding] = useState<GroupMessage | null>(null);
	const [openRoot, setOpenRoot] = useState<number | null>(null);
	const scroller = useRef<HTMLDivElement>(null);
	// Messages that arrive after the page opened rise into place; the history that was already there does not animate.
	const seenSeq = useRef({ group: group.id, seq: Math.max(0, ...messages.map((m) => m.seq)) });
	if (seenSeq.current.group !== group.id) seenSeq.current = { group: group.id, seq: Math.max(0, ...messages.map((m) => m.seq)) };

	// A different conversation starts at the messages again, with no thread open.
	useEffect(() => {
				setTab("messages");
		setOpenRoot(null);
		setDrawer(false);
	}, [group.id]);

	const openMore = (e: MouseEvent<HTMLButtonElement>) => {
		const r = e.currentTarget.getBoundingClientRect();
		const exportMd = async () => {
			const x = await groupsApi.exportGroup(group.id, "markdown");
			if (x) downloadText(x.filename, x.content, "text/markdown");
		};
		const exportJson = async () => {
			const x = await groupsApi.exportGroup(group.id, "json");
			if (x) downloadText(x.filename, x.content, "application/json");
		};
				showContextMenu(r.right - 220, r.bottom + 4, [
			...(direct && members[0] ? soloMenu({ bot: members[0], group, groups, onRemovedCurrent: () => (onBack ? onBack() : undefined) }) : []),
			{ label: t("clear"), danger: true, run: () => void clearAll() },
			{ label: t("exportMd"), run: () => void exportMd() },
			...(direct ? [] : [{ label: t("exportJson"), run: () => void exportJson() }]),
		]);
	};
	const clearAll = async () => {
		if (await confirmDialog(t("clearConfirm", { name: group.name }), { danger: true })) await groupsApi.clear(group.id);
	};
	const resend = (m: GroupMessage) => {
		// The user's own bubble: "send again" really posts it again.
		if (m.from.kind === "user") return void groupsApi.send(group.id, m.text, m.threadRoot !== undefined ? { threadRoot: m.threadRoot } : {});
		// A failed or refused reply: run the same question again for that member, without posting a copy of it.
		const ask = [...messages].reverse().find((x) => x.seq < m.seq && x.from.kind === "user" && x.threadRoot === m.threadRoot);
		if (!ask) return;
		const botId = m.blocked?.botId ?? (m.from.kind === "bot" ? m.from.botId : undefined);
		void groupsApi.rerun(group.id, ask.seq, botId).then((r) => {
			if (!r) toast(t("failedAction"), "error");
		});
	};
	const recall = async (m: GroupMessage) => {
		const r = await groupsApi.recall(group.id, m.seq);
		if (r && openRoot === m.seq) setOpenRoot(null);
	};

	const canResend = (m: GroupMessage) => !running && (m.from.kind === "user" ? !m.taskId : m.status === "error" || m.status === "aborted");
	const stream = useMemo(() => mainStream(messages), [messages]);
	const infos = useMemo(() => threadInfos(messages, bots), [messages, bots]);
	const turns = (running?.active ?? []).filter((a) => a.threadRoot === undefined);
	const draftKey = (running?.active ?? []).map((a) => a.draft?.text).join("");

	// Follow the conversation while the reader is near the bottom; leave them alone when they scrolled up to read.
	const nearBottom = useRef(true);
	useEffect(() => {
		const el = scroller.current;
		if (el && nearBottom.current && tab === "messages") el.scrollTop = el.scrollHeight;
	}, [stream.length, turns.length, running?.pending, draftKey, tab]);

	const tabs: { key: Tab; label: string; count?: number }[] = [
		{ key: "messages", label: c("tabMessages") },
		{ key: "threads", label: c("tabThreads"), count: infos.size },
		{ key: "tasks", label: c("tabTasks"), count: detail.tasks.filter((x) => x.status !== "done" && x.status !== "cancelled").length },
		{ key: "files", label: c("tabFiles") },
		{ key: "settings", label: p("tabSettings") },
	];
	const open = (root: number) => {
		setOpenRoot(root);
		setTab("messages");
	};
	// A member reported new files since the files tab was last opened: light a dot on the tab.
	const lastFilesAt = messages.reduce((n, m) => (m.files?.length ? Math.max(n, m.at) : n), 0);
	const filesDot = tab !== "files" && lastFilesAt > filesSeenAt(group.id);
	const lastSeq = messages.reduce((n, m) => Math.max(n, m.seq), 0);
	const openAccess = () => {
		setTab("settings");
		requestAnimationFrame(() => document.getElementById("group-access")?.scrollIntoView({ behavior: "smooth", block: "start" }));
	};
	const access = {
		level: group.access,
		onRetry: async (level: GroupAccess, m: GroupMessage) => {
			if (level !== group.access && !(await groupsApi.update(group.id, { access: level }))) return void toast(t("failedAction"), "error");
			resend(m);
		},
		onOpen: openAccess,
	};

	return (
		<div className="relative flex h-full min-h-0">
			<div className="flex h-full min-w-0 flex-1 flex-col">
				<header className="flex h-12 shrink-0 items-center gap-2.5 px-3">
					{onBack && (
						<button type="button" onClick={onBack} aria-label={t("back")} className="rounded-md p-1.5 text-ink-400 hover:bg-ink-800 hover:text-ink-100">
							<ArrowLeft className="size-4" />
						</button>
					)}
					{direct && members[0] && <BotTile bot={members[0]} size="md" live={Boolean(running)} />}
					{!direct && <GroupFace bots={members} size={36} />}
					<div className="min-w-0 flex-1">
						<div className="truncate text-base leading-tight font-semibold text-ink-100">{direct ? (members[0]?.name ?? group.name) : group.name}</div>
						<div className={clsx("truncate text-xs", direct && running ? "text-ember-300" : "text-ink-500")}>{direct ? (running ? `${s("working")}…` : members[0]?.intro) : group.topic || c("membersN", { n: members.length })}</div>
					</div>
					{!direct && <MembersMenu members={members} running={running} onManage={() => setTab("settings")} />}
					{direct && (
						<button type="button" onClick={() => setDrawer((v) => !v)} className={clsx("rounded-md px-2 py-1 text-xs hover:bg-ink-800 hover:text-ink-100", drawer ? "bg-ink-800 text-ink-100" : "text-ink-400")}>
							{s("settingsBtn")}
						</button>
					)}
					<button type="button" onClick={openMore} aria-label={c("groupMore")} title={c("groupMore")} className="rounded-md p-1.5 text-ink-400 hover:bg-ink-800 hover:text-ink-100">
						<Ellipsis className="size-4" />
					</button>
				</header>
				{direct && members[0]?.trial && <TrialBar bot={members[0]} />}
				<nav className="flex h-9 shrink-0 items-stretch gap-1 border-b hairline px-3">
					{tabs
						.filter((x) => !direct || x.key === "messages" || x.key === "files")
						.map((x) => (
							<button
								key={x.key}
								type="button"
								onClick={() => setTab(x.key)}
								className={clsx("relative flex items-center px-3 text-sm transition-colors", tab === x.key ? "text-ink-100 after:absolute after:inset-x-2 after:bottom-0 after:h-0.5 after:rounded-full after:bg-ember-500" : "text-ink-400 hover:text-ink-200")}
							>
								{x.label}
								{x.count ? <span className="ml-1.5 text-xs text-ink-500">{x.count}</span> : null}
								{x.key === "files" && filesDot && <span className="ml-1.5 size-1.5 rounded-full bg-ember-500" aria-hidden />}
							</button>
						))}
				</nav>

				{tab === "messages" && (
					<>
						<div
							ref={scroller}
							onScroll={(e) => {
								const el = e.currentTarget;
								nearBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
							}}
							className="min-h-0 flex-1 overflow-y-auto px-4 pt-6 pb-4 [mask-image:linear-gradient(to_bottom,transparent,black_20px)]"
						>
							<div className="mx-auto w-full max-w-3xl">
								{direct && members[0] && <p className="my-2 text-center text-xs text-ink-500">{c("directHint", { name: members[0].name })}</p>}
								{stream.length === 0 && turns.length === 0 && !direct && (
									<div className="py-16 text-center">
										<p className="text-base text-ink-200">{t("emptyChat")}</p>
										<p className="mt-1 text-xs text-ink-500">{t("emptyChatHint", { who: group.mode === "all" ? t("emptyChatAll") : group.mode === "mention" ? c("modeMention") : (members[0]?.name ?? t("emptyChatHost")) })}</p>
									</div>
								)}
								{stream.map((m, i) => (
									<MessageRow
										key={m.id}
										groupId={group.id}
										dir={detail.dir}
										m={m}
										prev={stream[i - 1]}
										bots={bots}
										tasks={detail.tasks}
										proposals={detail.proposals}
										thread={infos.get(m.seq)}
										openRoot={openRoot ?? undefined}
										fresh={m.seq > seenSeq.current.seq}
										onForward={m.from.kind === "system" ? undefined : () => setForwarding(m)}
										onReply={direct || m.from.kind === "system" ? undefined : () => open(m.seq)}
										onOpenThread={() => open(m.seq)}
										onResend={canResend(m) ? () => resend(m) : undefined}
										onRecall={m.from.kind === "system" || m.taskId || m.proposalId || running ? undefined : () => void recall(m)}
										access={m.blocked ? { level: access.level, onRetry: (level) => access.onRetry(level, m), onOpen: access.onOpen } : undefined}
									/>
								))}
								{running?.pending && running.threadRoot === undefined && turns.length === 0 && <Preparing queue={running.queue} bots={bots} />}
								{turns.map((a, i) => (
									<Working key={a.botId} turn={a} queue={i === 0 ? (running?.queue ?? []) : []} bots={bots} />
								))}
							</div>
						</div>
						<Composer
							groupId={group.id}
							members={members}
							running={turns.length > 0}
							direct={direct}
							placeholder={direct ? c("composerDirect", { name: members[0]?.name ?? "" }) : c("composerGroup", { name: group.name })}
						/>
					</>
				)}
				{tab === "threads" && <ThreadsPage groupId={group.id} bots={bots} onOpen={open} />}
				{tab === "tasks" && <TasksPage groupId={group.id} tasks={detail.tasks} bots={bots} members={members} />}
				{tab === "files" && <FilesPage groupId={group.id} dir={detail.dir} bots={bots} refreshKey={String(lastSeq)} live={Boolean(running)} />}
				{tab === "settings" && !direct && <SettingsPage group={group} bots={bots} dir={detail.dir} />}
			</div>

			{openRoot !== null && tab === "messages" && (
				<ThreadPane
					groupId={group.id}
					dir={detail.dir}
					root={openRoot}
					loaded={messages}
					bots={bots}
					members={members}
					tasks={detail.tasks}
					proposals={detail.proposals}
					running={running}
					onClose={() => setOpenRoot(null)}
					onForward={setForwarding}
					onResend={resend}
					onRecall={(m) => void recall(m)}
				/>
			)}

			{direct && drawer && <DirectSettings group={group} bot={members[0]} dir={detail.dir} onClose={() => setDrawer(false)} />}

			{forwarding && <ForwardDialog from={group.id} message={forwarding} groups={groups.filter((g) => g.id !== group.id && !g.archived && g.kind !== "direct")} onClose={() => setForwarding(null)} />}
		</div>
	);
}

interface ForwardDialogProps {
	from: string;
	message: GroupMessage;
	groups: GroupSummary[];
	onClose: () => void;
}

/** Pick another group to send a copy of one message to; it arrives as a quote, and only wakes the bots when asked to. */
function ForwardDialog({ from, message, groups, onClose }: ForwardDialogProps) {
	const t = useT(M);
	const [respond, setRespond] = useState(false);
	const go = async (to: string) => {
		const r = await groupsApi.forward(from, message.seq, to, respond);
		if (!r) return toast(t("failedAction"), "error");
		toast(t("forwarded"));
		onClose();
	};
	return (
		<Dialog title={t("forwardTo")} onClose={onClose}>
			{groups.length === 0 && <p className="text-sm text-ink-500">{t("noOtherGroups")}</p>}
			<ul className="space-y-0.5">
				{groups.map((g) => (
					<li key={g.id}>
						<button type="button" onClick={() => void go(g.id)} className="w-full rounded-lg px-2 py-2 text-left text-sm text-ink-100 hover:bg-ink-850">
							{g.name}
						</button>
					</li>
				))}
			</ul>
			<label className="flex items-center gap-2 text-sm text-ink-300">
				<input type="checkbox" checked={respond} onChange={(e) => setRespond(e.target.checked)} />
				{t("forwardRespond")}
			</label>
			<div className="flex justify-end">
				<Button onClick={onClose}>{t("cancel")}</Button>
			</div>
		</Dialog>
	);
}
