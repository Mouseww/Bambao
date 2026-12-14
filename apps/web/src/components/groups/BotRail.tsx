import clsx from "clsx";
import { Plus } from "lucide-react";
import { useState } from "react";
import { relativeTime, useT } from "../../lib/i18n.ts";
import { showContextMenu } from "../../lib/contextMenu.ts";
import { usePrefs } from "../../lib/prefs.ts";
import { type Bot, type GroupSummary } from "./api.ts";
import { BotTile } from "./BotTile.tsx";
import { S } from "./copy-solo.ts";
import { railOrder } from "./rail-order.ts";

const PIN_KEY = "bambao.pinnedBots";

function loadPins(): string[] {
	try {
		const v = JSON.parse(localStorage.getItem(PIN_KEY) ?? "[]") as unknown;
		return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
	} catch {
		return [];
	}
}

interface BotRailProps {
	bots: Bot[];
	/** Every group summary, private chats included. */
	groups: GroupSummary[];
	/** The member whose private chat is open. */
	activeId?: string;
	onOpen: (botId: string) => void;
	onNewChat: (botId: string) => void;
	onEdit: (bot: Bot) => void;
	onAdd: () => void;
}

/** One row per bot: its face, its name and the last thing in its newest private chat; a busy bot shows that instead. */
export function BotRail({ bots, groups, activeId, onOpen, onNewChat, onEdit, onAdd }: BotRailProps) {
	const s = useT(S);
	const lang = usePrefs((p) => p.lang);
	const [pins, setPins] = useState(loadPins);
	const togglePin = (id: string) => {
		const next = pins.includes(id) ? pins.filter((x) => x !== id) : [...pins, id];
		setPins(next);
		localStorage.setItem(PIN_KEY, JSON.stringify(next));
	};
	const rows = railOrder(bots, groups, pins);
	return (
		<div className="mb-2">
			<div className="px-2.5 pt-1 pb-1 font-mono text-[11px] tracking-wider text-ink-500 uppercase">{s("railTitle")}</div>
			{rows.map((b) => {
				const chats = groups.filter((g) => g.kind === "direct" && !g.archived && g.members[0] === b.id).sort((x, y) => y.updatedAt - x.updatedAt);
				const newest = chats[0];
				const busy = chats.some((g) => g.running);
				const preview = newest?.last ? newest.last.text : b.intro;
				const menu = (x: number, y: number) =>
					showContextMenu(x, y, [
						{ label: s("newChat"), run: () => onNewChat(b.id) },
						{ label: pins.includes(b.id) ? s("unpin") : s("pin"), run: () => togglePin(b.id) },
						{ label: s("editBot"), run: () => onEdit(b) },
					]);
				return (
					<button
						key={b.id}
						type="button"
						onClick={() => onOpen(b.id)}
						onContextMenu={(e) => {
							e.preventDefault();
							menu(e.clientX, e.clientY);
						}}
						className={clsx("flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left transition-colors max-md:min-h-14", b.id === activeId ? "bg-[rgb(var(--hair)/0.08)]" : "hover:bg-[rgb(var(--hair)/0.05)]")}
					>
						<BotTile bot={b} size="lg" badge={false} live={busy} />
						<span className="min-w-0 flex-1">
							<span className="flex items-center gap-1.5">
								<span className="truncate text-sm font-semibold text-ink-100">{b.name}</span>
								{b.trial && <span className="shrink-0 rounded border border-ink-700 px-1 text-[10px] text-ink-400">{s("trialBadge")}</span>}
								{newest?.last && !busy && <span className="ml-auto shrink-0 text-xs font-normal text-ink-500 max-md:hidden">{relativeTime(new Date(newest.last.at).toISOString(), lang)}</span>}
							</span>
							<span className={clsx("block truncate text-xs", busy ? "text-ember-300" : "text-ink-500")}>{busy ? `${s("working")}…` : preview}</span>
						</span>
					</button>
				);
			})}
			<button type="button" onClick={onAdd} className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-xs text-ink-500 hover:text-ink-200">
				<span className="grid size-8 shrink-0 place-items-center rounded-xl border border-dashed border-ink-600">
					<Plus className="size-4" />
				</span>
				{s("addBot")}
			</button>
		</div>
	);
}
