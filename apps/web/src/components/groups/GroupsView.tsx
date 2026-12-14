import clsx from "clsx";
import { Archive, Ellipsis, Plus, Store, Upload, Users } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { relativeTime, useT } from "../../lib/i18n.ts";
import { showContextMenu } from "../../lib/contextMenu.ts";
import { confirmDialog } from "../../lib/dialogs.ts";
import { usePrefs } from "../../lib/prefs.ts";
import { useIsMobile } from "../../lib/viewport.ts";
import { toast } from "../../lib/store.ts";
import { Button, Dialog, Empty } from "../ui.tsx";
import { BotEditor } from "./BotEditor.tsx";
import { type Bot, botById, groupsApi, type GroupSummary, useGroupsData } from "./api.ts";
import { BotTile, GroupFace } from "./BotTile.tsx";
import { BotRail } from "./BotRail.tsx";
import { S } from "./copy-solo.ts";
import { OPEN_BOT_EVENT, OPEN_BOT_KEY } from "./SoloChat.tsx";
import { C } from "./copy.ts";
import { GroupChat } from "./GroupChat.tsx";
import { K } from "./market/market-copy.ts";
import { MarketView } from "./market/MarketView.tsx";
import { M } from "./messages.ts";
import { MemberLibrary } from "./MemberLibrary.tsx";
import { NewGroup } from "./NewGroup.tsx";

const LAST_KEY = "bambao.group";

/** The groups page: the list of groups on the left, the open group's conversation on the right. */
export function GroupsView() {
	const t = useT(M);
	const isMobile = useIsMobile();
	const { data: list } = useGroupsData(() => groupsApi.list(), []);
	const [openId, setOpenId] = useState<string | null>(() => localStorage.getItem(LAST_KEY));
	const [creating, setCreating] = useState(false);
	const [botsOpen, setBotsOpen] = useState(false);
	const [marketOpen, setMarketOpen] = useState(false);
	const [editingBot, setEditingBot] = useState<Bot | "new" | null>(null);

	const [showArchived, setShowArchived] = useState(false);
	const fileInput = useRef<HTMLInputElement>(null);
	const importFile = async (file: File | undefined) => {
		if (!file) return;
		const r = await groupsApi.importGroup(await file.text());
		if (!r) return toast(t("importBad"), "error");
		open(r.group.id);
	};

	const all = list?.groups ?? [];
	// Private chats live under their member in the rail; only real groups are listed as groups.
	const groups = all.filter((g) => !g.archived && g.kind !== "direct");
	const archived = all.filter((g) => g.archived && g.kind !== "direct");
	const bots = list?.bots ?? [];
	const openMember = async (botId: string, fresh = false) => {
		const r = await groupsApi.direct(botId, fresh);
		if (!r) return toast(t("failedAction"), "error");
		open(r.group.id);
	};
	// The command palette (and a trial started in the market) asks for a bot's chat from outside this page.
	useEffect(() => {
		const go = (botId: string, fresh: boolean) => void openMember(botId, fresh);
		const pending = sessionStorage.getItem(OPEN_BOT_KEY);
		if (pending && list) {
			sessionStorage.removeItem(OPEN_BOT_KEY);
			const [id, flag] = pending.split(":");
			if (id) go(id, flag === "new");
		}
		const onEvent = (e: Event) => {
			const d = (e as CustomEvent<{ botId?: string; groupId?: string; fresh?: boolean }>).detail;
			if (d?.groupId) open(d.groupId);
			else if (d?.botId) go(d.botId, d.fresh === true);
		};
		window.addEventListener(OPEN_BOT_EVENT, onEvent);
		return () => window.removeEventListener(OPEN_BOT_EVENT, onEvent);
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [Boolean(list)]);
	// A remembered group that was deleted elsewhere falls back to the newest one (on wide screens).
	const current = all.find((g) => g.id === openId) ?? (isMobile ? undefined : groups[0]);

	function open(id: string | null) {
		setMarketOpen(false);
		setOpenId(id);
		if (id) localStorage.setItem(LAST_KEY, id);
		else localStorage.removeItem(LAST_KEY);
	}

	const listPane = (
		<aside className={clsx("flex min-h-0 flex-col border-r hairline", isMobile ? "w-full" : "w-72 shrink-0")}>
			<div className="flex h-12 shrink-0 items-center justify-between border-b hairline px-4">
				<span className="flex min-w-0 items-baseline gap-1.5">
					<span className="text-sm font-semibold text-ink-100">{t("title")}</span>
					{groups.length > 0 && <span className="text-xs text-ink-500">{groups.length}</span>}
				</span>
				<span className="flex items-center gap-0.5">
					<input
						ref={fileInput}
						type="file"
						accept=".json,application/json"
						hidden
						onChange={(e) => {
							void importFile(e.target.files?.[0]);
							e.target.value = "";
						}}
					/>
					<button type="button" onClick={() => fileInput.current?.click()} title={t("importGroup")} aria-label={t("importGroup")} className="rounded-md p-1.5 text-ink-400 hover:bg-ink-800 hover:text-ink-100">
						<Upload className="size-4" />
					</button>
					<button type="button" onClick={() => setCreating(true)} title={t("newGroup")} aria-label={t("newGroup")} className="rounded-md p-1.5 text-ink-400 hover:bg-ink-800 hover:text-ink-100">
						<Plus className="size-4" />
					</button>
				</span>
			</div>
			<div className="min-h-0 flex-1 overflow-y-auto px-2 pt-2 pb-2">
					{list && (
						<BotRail
							bots={bots}
							groups={all}
							activeId={current?.kind === "direct" ? current.members[0] : undefined}
							onOpen={(id) => void openMember(id)}
							onNewChat={(id) => void openMember(id, true)}
							onEdit={(b) => setEditingBot(b)}
							onAdd={() => setEditingBot("new")}
						/>
					)}
					{list && groups.length > 0 && <div className="px-2.5 pt-1 pb-1 font-mono text-[11px] tracking-wider text-ink-500 uppercase">{t("title")}</div>}
					{list && groups.length === 0 && archived.length === 0 && (
					<div className="px-2 py-4 text-center">
						<p className="text-sm text-ink-300">{t("noGroups")}</p>
						<p className="mt-1 text-xs text-ink-500">{t("noGroupsHint")}</p>
						<Button variant="outline" className="mt-3" onClick={() => setCreating(true)}>
							<Plus className="size-3.5" />
							{t("newGroup")}
						</Button>
					</div>
				)}
				{groups.map((g) => (
					<GroupRow key={g.id} g={g} bots={bots} active={g.id === current?.id} onOpen={() => open(g.id)} onRemoved={() => g.id === current?.id && open(null)} />
				))}
				{archived.length > 0 && (
					<>
						<button type="button" onClick={() => setShowArchived((v) => !v)} className="mt-2 flex w-full items-center gap-2 px-2.5 py-1.5 text-xs text-ink-500 hover:text-ink-300">
							<Archive className="size-3.5" />
							{t("archivedN", { n: archived.length })}
						</button>
						{showArchived && archived.map((g) => <GroupRow key={g.id} g={g} bots={bots} active={g.id === current?.id} onOpen={() => open(g.id)} onRemoved={() => g.id === current?.id && open(null)} />)}
					</>
				)}
			</div>
			<div className="shrink-0 border-t hairline p-2">
				<MemberLibrary bots={bots.filter((b) => !b.trial)} busy={(id) => all.some((g) => g.running && g.members.includes(id) && (g.kind === "direct" || g.id === current?.id))} activeId={current?.kind === "direct" ? current.members[0] : undefined} onChat={(id) => void openMember(id)} onEdit={() => setBotsOpen(true)} onMarket={() => setMarketOpen(true)} />
			</div>
		</aside>
	);

	const chatPane = marketOpen ? (
		<MarketView bots={bots} onClose={() => setMarketOpen(false)} />
	) : current ? (
		<GroupPane key={current.id} id={current.id} bots={bots} groups={all} onBack={isMobile ? () => open(null) : undefined} />
	) : (
		<div className="grid flex-1 place-items-center">
			<Empty icon={<Users className="size-5" />} title={t("pickGroup")}>
				<Button variant="outline" className="mt-1" onClick={() => setCreating(true)}>
					<Plus className="size-3.5" />
					{t("newGroup")}
				</Button>
			</Empty>
		</div>
	);

	return (
		<div className="relative flex h-full min-h-0">
			{isMobile ? (current || marketOpen ? <section className="flex min-w-0 flex-1 flex-col">{chatPane}</section> : listPane) : (
				<>
					{listPane}
					<section className="flex min-w-0 flex-1 flex-col">{chatPane}</section>
				</>
			)}
			{creating && list && (
				<NewGroup
					bots={bots}
					templates={list.templates}
					onClose={() => setCreating(false)}
					onCreated={(g) => {
						setCreating(false);
						open(g.id);
					}}
				/>
			)}
			{editingBot && <BotEditor bot={editingBot === "new" ? undefined : editingBot} onClose={() => setEditingBot(null)} />}
				{botsOpen && (
				<BotsDialog
					bots={bots}
					onClose={() => setBotsOpen(false)}
					onMarket={() => {
						setBotsOpen(false);
						setMarketOpen(true);
					}}
				/>
			)}
		</div>
	);
}

function GroupRow({ g, bots, active, onOpen, onRemoved }: { g: GroupSummary; bots: Bot[]; active: boolean; onOpen: () => void; onRemoved: () => void }) {
	const t = useT(M);
	const c = useT(C);
	const s = useT(S);
	const lang = usePrefs((st) => st.lang);
	const who = g.last ? (g.last.from.kind === "user" ? t("you") : g.last.from.kind === "system" ? t("system") : (botById(bots, g.last.from.botId)?.name ?? t("removedBot"))) : "";
	const menu = (x: number, y: number) =>
		showContextMenu(x, y, [
			{ label: g.archived ? t("unarchive") : t("archive"), run: () => void groupsApi.update(g.id, { archived: !g.archived }) },
			{
				label: t("remove"),
				danger: true,
				run: () =>
					void (async () => {
						if (!(await confirmDialog(t("removeConfirm", { name: g.name }), { danger: true }))) return;
						if (await groupsApi.remove(g.id)) onRemoved();
					})(),
			},
		]);
	return (
		<div className="group/row relative" onContextMenu={(e) => { e.preventDefault(); menu(e.clientX, e.clientY); }}>
			<button
				type="button"
				onClick={onOpen}
				className={clsx("flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors max-md:min-h-14", active ? "bg-[rgb(var(--hair)/0.08)]" : "hover:bg-[rgb(var(--hair)/0.05)]")}
			>
				<span className="self-start">
						<GroupFace bots={g.members.map((id) => botById(bots, id)).filter((b): b is Bot => Boolean(b))} size={36} />
					</span>
				<span className="min-w-0 flex-1">
					<span className="flex items-center gap-1.5">
						<span className="truncate text-sm text-ink-100">{g.name}</span>
						{g.running && <span className="size-1.5 shrink-0 animate-breathe rounded-full bg-ember-400" />}
						{g.last && <span className="ml-auto shrink-0 text-xs text-ink-500 group-hover/row:invisible max-md:hidden">{relativeTime(new Date(g.last.at).toISOString(), lang)}</span>}
					</span>
					<span className={clsx("block truncate text-xs", g.running ? "text-ember-300" : "text-ink-500")}>{g.running ? `${s("working")}…` : g.last ? `${who}: ${g.last.text}` : g.topic || t("membersN", { n: g.members.length })}</span>
						{active && g.members.length > 0 && (
							<span className="mt-1.5 flex gap-[3px]">
								{g.members.slice(0, 6).map((id) => (
									<BotTile key={id} bot={botById(bots, id)} size="xs" badge={false} />
								))}
							</span>
						)}
					</span>
			</button>
			<button
				type="button"
				aria-label={c("groupMore")}
				onClick={(e) => {
					const r = e.currentTarget.getBoundingClientRect();
					menu(r.left, r.bottom + 4);
				}}
				className="absolute top-2 right-2 rounded-md p-0.5 text-ink-400 opacity-0 hover:bg-ink-800 hover:text-ink-100 focus:opacity-100 group-hover/row:opacity-100 max-md:opacity-100"
			>
				<Ellipsis className="size-4" />
			</button>
		</div>
	);
}

/** Loads one group and keeps it fresh while it is open. */
function GroupPane({ id, bots, groups, onBack }: { id: string; bots: Bot[]; groups: GroupSummary[]; onBack?: () => void }) {
	const { data } = useGroupsData(() => groupsApi.get(id), [id]);
	if (!data) return <div className="flex-1" />;
	return <GroupChat detail={data} bots={bots} groups={groups} onBack={onBack} />;
}

/** Every bot, shared by all groups: open one to edit it, or make a new one. */
function BotsDialog({ bots, onClose, onMarket }: { bots: Bot[]; onClose: () => void; onMarket: () => void }) {
	const k = useT(K);
	const t = useT(M);
	const [editing, setEditing] = useState<Bot | "new" | null>(null);
	useEffect(() => {
		if (editing && editing !== "new" && !bots.some((b) => b.id === editing.id)) setEditing(null);
	}, [bots, editing]);
	if (editing) return <BotEditor bot={editing === "new" ? undefined : editing} onClose={() => setEditing(null)} />;
	return (
		<Dialog title={t("bots")} onClose={onClose}>
			<p className="-mt-2 text-xs text-ink-500">{t("botsHint")}</p>
			<ul className="space-y-0.5">
				{bots.map((b) => (
					<li key={b.id}>
						<button type="button" onClick={() => setEditing(b)} className="flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left hover:bg-ink-850">
							<BotTile bot={b} size="lg" />
							<span className="min-w-0 flex-1">
								<span className="block text-sm text-ink-100">{b.name}</span>
								<span className="block truncate text-xs text-ink-500">{b.intro}</span>
							</span>
							{b.model && <span className="shrink-0 font-mono text-xs text-ink-500">{b.model.id}</span>}
						</button>
					</li>
				))}
			</ul>
			<div className="flex justify-end gap-2">
				<Button variant="outline" onClick={onMarket}>
					<Store className="size-3.5" />
					{k("goMarket")}
				</Button>
				<Button variant="outline" onClick={() => setEditing("new")}>
					<Plus className="size-3.5" />
					{t("newBot")}
				</Button>
			</div>
		</Dialog>
	);
}
