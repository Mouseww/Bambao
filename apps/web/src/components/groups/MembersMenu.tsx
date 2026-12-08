import clsx from "clsx";
import { ChevronDown, Settings2 } from "lucide-react";
import { useT } from "../../lib/i18n.ts";
import { usePopover } from "../TitleBar.tsx";
import type { Bot, RunningState } from "./api.ts";
import { BotTile } from "./BotTile.tsx";
import { P } from "./copy-polish.ts";
import { type MemberState, memberState } from "./member-state.ts";

const DOT: Record<MemberState, string> = { working: "bg-ember-500 animate-breathe", queued: "bg-amber-500", idle: "bg-ink-600" };

/** A member's face with a small dot for what it is doing. */
export function FaceWithState({ bot, state, size = "sm" }: { bot: Bot; state: MemberState; size?: "sm" | "lg" }) {
	return (
		<span className="relative inline-flex">
			<BotTile bot={bot} size={size} badge={false} />
			<span className={clsx("absolute -right-0.5 -bottom-0.5 size-2 rounded-full ring-2 ring-[var(--color-ink-950)]", DOT[state])} />
		</span>
	);
}

interface MembersMenuProps {
	members: Bot[];
	running: RunningState | null | undefined;
	/** Open the settings tab, where members are added and removed. */
	onManage: () => void;
}

/** "3 members ▾" in the group header: faces with what each is doing, and the list with a way to manage it. */
export function MembersMenu({ members, running, onManage }: MembersMenuProps) {
	const p = useT(P);
	const { open, setOpen, ref } = usePopover();
	const label = { working: p("stWorking"), queued: p("stQueued"), idle: p("stIdle") };
	return (
		<div ref={ref} className="relative">
			<button
				type="button"
				onClick={() => setOpen(!open)}
				aria-expanded={open}
				className="flex items-center gap-2 rounded-full border border-[rgb(var(--hair)/0.1)] py-1 pr-2 pl-1.5 text-xs text-ink-400 hover:border-[rgb(var(--hair)/0.2)] hover:text-ink-200"
			>
				<span className="flex gap-[3px] max-sm:hidden">
					{members.slice(0, 4).map((m) => (
						<FaceWithState key={m.id} bot={m} state={memberState(m.id, running)} />
					))}
				</span>
				{p("membersBtn", { n: members.length })}
				<ChevronDown className="size-3" />
			</button>
			{open && (
				<div className="sheen absolute top-full right-0 z-20 mt-1.5 w-72 overflow-hidden rounded-xl border border-ink-700 bg-pop p-1.5 shadow-lg">
					<div className="px-2 pt-1 pb-1.5 text-xs text-ink-500">{p("inGroup")}</div>
					{members.map((m) => {
						const state = memberState(m.id, running);
						return (
							<div key={m.id} className="flex items-center gap-2.5 rounded-lg px-2 py-1.5">
								<FaceWithState bot={m} state={state} size="lg" />
								<span className="min-w-0 flex-1">
									<span className="block truncate text-sm text-ink-100">{m.name}</span>
									<span className="block truncate text-xs text-ink-500">{m.intro}</span>
								</span>
								<span className={clsx("shrink-0 text-xs", state === "working" ? "text-ember-300" : state === "queued" ? "text-amber-500" : "text-ink-500")}>{label[state]}</span>
							</div>
						);
					})}
					<button
						type="button"
						onClick={() => {
							setOpen(false);
							onManage();
						}}
						className="mt-1 flex w-full items-center gap-2 rounded-lg border-t hairline px-2 pt-2 pb-1.5 text-left text-sm text-ink-400 hover:text-ink-100"
					>
						<Settings2 className="size-3.5" />
						{p("manageMembers")}
					</button>
				</div>
			)}
		</div>
	);
}
