import clsx from "clsx";
import { ChevronUp, Pencil, Store } from "lucide-react";
import { useT } from "../../lib/i18n.ts";
import { usePopover } from "../TitleBar.tsx";
import type { Bot } from "./api.ts";
import { BotTile } from "./BotTile.tsx";
import { P } from "./copy-polish.ts";
import { K } from "./market/market-copy.ts";

interface MemberLibraryProps {
	bots: Bot[];
	/** Whether a member is talking somewhere the user can see. */
	busy: (botId: string) => boolean;
	/** The member whose private chat is open. */
	activeId?: string;
	/** Open the private chat with a member. */
	onChat: (botId: string) => void;
	/** Open the editor for members and presets. */
	onEdit: () => void;
	/** Open the bot market. */
	onMarket: () => void;
}

/** The foot of the group list: every member as a face; open it to chat with one privately or to edit them. */
export function MemberLibrary({ bots, busy, activeId, onChat, onEdit, onMarket }: MemberLibraryProps) {
	const p = useT(P);
	const k = useT(K);
	const { open, setOpen, ref } = usePopover();
	return (
		<div ref={ref} className="relative">
			<button
				type="button"
				onClick={() => setOpen(!open)}
				aria-expanded={open}
				className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-sm text-ink-300 hover:bg-[rgb(var(--hair)/0.05)] max-md:min-h-11"
			>
				<span className="shrink-0">{p("memberLib")}</span>
				<span className="ml-auto flex min-w-0 gap-[3px] overflow-hidden">
					{bots.slice(0, 6).map((b) => (
						<BotTile key={b.id} bot={b} size="sm" badge={false} live={busy(b.id)} />
					))}
				</span>
				<ChevronUp className={clsx("size-3.5 shrink-0 text-ink-500 transition-transform", !open && "rotate-180")} />
			</button>
			{open && (
				<div className="sheen absolute bottom-full left-0 z-20 mb-1.5 w-full overflow-hidden rounded-xl border border-ink-700 bg-pop p-1.5 shadow-lg">
					<div className="px-2 pt-1 pb-1.5 text-xs text-ink-500">{p("memberLibHint")}</div>
					<div className="max-h-80 overflow-y-auto">
						{bots.map((b) => (
							<button
								key={b.id}
								type="button"
								onClick={() => {
									setOpen(false);
									onChat(b.id);
								}}
								className={clsx("flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left", b.id === activeId ? "bg-[rgb(var(--hair)/0.08)]" : "hover:bg-[rgb(var(--hair)/0.05)]")}
							>
								<BotTile bot={b} size="md" badge={false} live={busy(b.id)} />
								<span className="min-w-0 flex-1">
									<span className="block truncate text-sm text-ink-100">{b.name}</span>
									<span className="block truncate text-xs text-ink-500">{b.intro}</span>
								</span>
								{busy(b.id) && <span className="size-1.5 shrink-0 animate-breathe rounded-full bg-ember-400" />}
							</button>
						))}
					</div>
					<button
						type="button"
						onClick={() => {
							setOpen(false);
							onEdit();
						}}
						className="mt-1 flex w-full items-center gap-2 border-t hairline px-2 pt-2 pb-1.5 text-left text-sm text-ink-400 hover:text-ink-100"
					>
						<Pencil className="size-3.5" />
						{p("editMembers")}
						<span className="ml-auto font-mono text-xs text-ink-500">{bots.length}</span>
					</button>
					<button
						type="button"
						onClick={() => {
							setOpen(false);
							onMarket();
						}}
						className="flex w-full items-center gap-2 px-2 py-1.5 text-left text-sm text-ember-200 hover:text-ember-100"
					>
						<Store className="size-3.5" />
						{k("goMarket")}
					</button>
				</div>
			)}
		</div>
	);
}
