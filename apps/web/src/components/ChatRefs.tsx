import clsx from "clsx";
import { Hash, X } from "lucide-react";
import type { ReferencedChat, SessionSummary } from "@bambao/protocol";
import { chatTitle } from "../lib/chat-refs.ts";
import { defineMessages, relativeTime, useT } from "../lib/i18n.ts";
import { usePrefs } from "../lib/prefs.ts";

const M = defineMessages({
	zh: { remove: "移除引用", count: "{n} 条消息" },
	en: { remove: "Remove reference", count: "{n} messages" },
});

/** Referenced chats as small cards: removable above the input, clickable above a sent message. */
export function ChatChips({ chats, onRemove, onOpen, className }: { chats: readonly ReferencedChat[]; onRemove?: (id: string) => void; onOpen?: (id: string) => void; className?: string }) {
	const t = useT(M);
	if (!chats.length) return null;
	return (
		<div className={clsx("flex flex-wrap gap-1.5", className)}>
			{chats.map((c) => (
				<div key={c.id} className={clsx("flex max-w-60 items-center gap-1.5 rounded-lg border border-ink-700 bg-ink-900 px-2.5 py-1.5", onOpen && "cursor-pointer hover:border-ink-600")} title={c.title} onClick={onOpen ? () => onOpen(c.id) : undefined}>
					<Hash className="size-3.5 shrink-0 text-ink-400" />
					<span className="min-w-0 truncate text-xs text-ink-200">{c.title}</span>
					{onRemove && (
						<button type="button" onClick={() => onRemove(c.id)} className="grid size-4 shrink-0 place-items-center rounded-full text-ink-400 hover:bg-rose-500 hover:text-white" title={t("remove")} aria-label={t("remove")}>
							<X className="size-3" />
						</button>
					)}
				</div>
			))}
		</div>
	);
}

/** The "#" suggestion list, drawn like the "@" one. */
export function ChatSuggestions({ items, cursor, onPick, onHover }: { items: readonly SessionSummary[]; cursor: number; onPick: (s: SessionSummary) => void; onHover: (index: number) => void }) {
	const t = useT(M);
	const lang = usePrefs((p) => p.lang);
	return (
		<>
			{items.map((s, i) => (
				<button
					key={s.id}
					type="button"
					onMouseDown={(e) => {
						e.preventDefault();
						onPick(s);
					}}
					onMouseEnter={() => onHover(i)}
					className={clsx("flex w-full items-baseline gap-2 px-3.5 py-2 text-left", i === cursor ? "bg-ink-800" : "hover:bg-ink-850")}
				>
					<Hash className="size-3.5 shrink-0 self-center text-ink-400" />
					<span className="min-w-0 flex-1 truncate text-sm text-ink-100">{chatTitle(s)}</span>
					<span className="shrink-0 text-xs text-ink-500">
						{t("count", { n: s.messageCount })} · {relativeTime(s.modified, lang)}
					</span>
				</button>
			))}
		</>
	);
}
