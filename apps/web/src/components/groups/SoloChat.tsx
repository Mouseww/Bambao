import { Check, FolderOpen, LoaderCircle, Lock, X } from "lucide-react";
import { useEffect, useState } from "react";
import { useT } from "../../lib/i18n.ts";
import { type ContextMenuItem } from "../../lib/contextMenu.ts";
import { confirmDialog, promptDialog } from "../../lib/dialogs.ts";
import { call, toast } from "../../lib/store.ts";
import { Button } from "../ui.tsx";
import { type Bot, type Group, groupsApi, type GroupSummary } from "./api.ts";
import { AccessSection } from "./GroupSettings.tsx";
import { S } from "./copy-solo.ts";
import { M } from "./messages.ts";

/** Where the command palette leaves "open this bot" for the groups page to pick up when it mounts. */
export const OPEN_BOT_KEY = "bambao.openBot";
export const OPEN_BOT_EVENT = "bambao:open-bot";

type Patch = Parameters<typeof groupsApi.update>[1];

/** Asks the groups page to open a bot's newest chat, a fresh one, or one specific chat. */
export function openChat(detail: { botId?: string; groupId?: string; fresh?: boolean }): void {
	window.dispatchEvent(new CustomEvent(OPEN_BOT_EVENT, { detail }));
}

export const chatTitle = (g: Pick<Group, "title">, untitled: string): string => g.title || untitled;

/** The "..." menu of a private chat: another chat, the past ones, rename, delete. */
export function useSoloMenu(): (opts: { bot: Bot; group: Group; groups: GroupSummary[]; onRemovedCurrent: () => void }) => ContextMenuItem[] {
	const s = useT(S);
	const untitled = s("untitled");
	return (opts) => {
	const { bot, group, groups } = opts;
	const mine = groups.filter((g) => g.kind === "direct" && g.members[0] === bot.id && !g.archived).sort((a, b) => b.updatedAt - a.updatedAt);
	const past = mine.filter((g) => g.id !== group.id).slice(0, 6);
	return [
		{ label: s("newChat"), run: () => openChat({ botId: bot.id, fresh: true }) },
		...past.map((g) => ({ label: `${s("history")} · ${chatTitle(g, untitled)}`, run: () => openChat({ groupId: g.id }) })),
		{
			label: s("renameChat"),
			run: () =>
				void (async () => {
					const v = await promptDialog(s("renamePrompt"), chatTitle(group, ""));
					if (v?.trim()) await groupsApi.update(group.id, { title: v.trim() });
				})(),
		},
		...(mine.length > 1
			? [
					{
						label: s("deleteChat"),
						danger: true,
						run: () =>
							void (async () => {
								if (!(await confirmDialog(s("deleteChatConfirm", { title: chatTitle(group, untitled) }), { danger: true }))) return;
								if (await groupsApi.remove(group.id)) opts.onRemovedCurrent();
							})(),
					},
				]
			: []),
	];
	};
}

interface DirectSettingsProps {
	group: Group;
	bot: Bot | undefined;
	dir: string;
	onClose: () => void;
}

/** A drawer with the few settings a private chat has; each change is saved as it is made. */
export function DirectSettings({ group, bot, dir, onClose }: DirectSettingsProps) {
	const s = useT(S);
	const [local, setLocal] = useState<Patch>({});
	const [state, setState] = useState<"idle" | "saving" | "saved" | "failed">("idle");
	useEffect(() => setLocal({}), [group]);
	const g = { ...group, ...local };
	const save = async (patch: Patch) => {
		setLocal((l) => ({ ...l, ...patch }));
		setState("saving");
		const r = await groupsApi.update(group.id, patch);
		setState(r ? "saved" : "failed");
		if (!r) setLocal({});
	};
	return (
		<aside className="absolute inset-y-0 right-0 z-20 flex w-[400px] max-w-full flex-col border-l hairline bg-pop shadow-2xl">
			<div className="flex items-start gap-3 border-b hairline px-5 py-4">
				<div className="min-w-0 flex-1">
					<h3 className="text-base font-semibold text-ink-100">{s("drawerTitle")}</h3>
					<p className="truncate text-xs text-ink-500">{s("drawerSub", { title: chatTitle(group, s("untitled")) })}</p>
				</div>
				<button type="button" onClick={onClose} aria-label="close" className="rounded-md p-1 text-ink-400 hover:bg-ink-800 hover:text-ink-100">
					<X className="size-4" />
				</button>
			</div>
			<div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-4">
				{bot?.trial ? (
					<p className="flex items-start gap-2 rounded-lg border border-[rgb(var(--hair)/0.1)] p-3 text-sm text-ink-300">
						<Lock className="mt-0.5 size-4 shrink-0 text-ink-500" />
						{s("trialLocked")}
					</p>
				) : (
					<AccessSection group={g} onSave={(patch) => void save(patch)} />
				)}
				<div>
					<div className="text-sm font-semibold text-ink-100">{s("drawerFolder")}</div>
					<div className="mt-1 truncate font-mono text-xs text-ink-400">{dir}</div>
					<div className="text-xs text-ink-500">{s("drawerFolderHint")}</div>
					<Button variant="ghost" className="mt-1" onClick={() => void call((cl) => cl.rpc("system.openIn", { app: "files", path: dir }))}>
						<FolderOpen className="size-3.5" />
						{s("openFolder")}
					</Button>
				</div>
			</div>
			<div className="flex items-center gap-1.5 border-t hairline px-5 py-3 text-xs text-ink-500">
				{state === "saving" ? <LoaderCircle className="size-3.5 animate-spin" /> : state === "saved" ? <Check className="size-3.5" /> : null}
			</div>
		</aside>
	);
}

/** Above a trial chat: what the trial is, and the two ways out. */
export function TrialBar({ bot }: { bot: Bot }) {
	const s = useT(S);
	const m = useT(M);
	const join = async () => {
		const base = bot.name.replace(/（试聊）$|\(trial\)$/, "");
		let name = base;
		for (;;) {
			const r = await groupsApi.saveBot({ id: bot.id, name, trial: false });
			if (r) return toast(s("joined"));
			const next = await promptDialog(`${s("trialNameTaken")}\n${s("trialRename")}`, base);
			if (!next?.trim()) return;
			name = next.trim().replace(/[@\s]+/g, "");
		}
	};
	const end = async () => {
		if (!(await confirmDialog(s("trialEndConfirm"), { danger: true }))) return;
		if (!(await groupsApi.removeBot(bot.id))) toast(m("failedAction"), "error");
	};
	return (
		<div className="mx-4 mt-2 flex items-center gap-2 rounded-xl border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-sm text-amber-200">
			<Lock className="size-4 shrink-0" />
			<span className="min-w-0 flex-1 truncate">{s("trialBar")}</span>
			<Button onClick={() => void join()}>{s("trialJoin")}</Button>
			<Button variant="outline" onClick={() => void end()}>
				{s("trialEnd")}
			</Button>
		</div>
	);
}
