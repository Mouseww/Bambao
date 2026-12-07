import clsx from "clsx";
import { ArrowUp, Square } from "lucide-react";
import { type CSSProperties, type KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import { useT } from "../../lib/i18n.ts";
import { toast } from "../../lib/store.ts";
import { type Bot, groupsApi } from "./api.ts";
import { BotTile, RUNTIME_LABEL } from "./BotTile.tsx";
import { C } from "./copy.ts";
import { M } from "./messages.ts";

interface ComposerProps {
	groupId: string;
	members: Bot[];
	running: boolean;
	placeholder: string;
	/** A private chat: no @ needed, so no menu. */
	direct?: boolean;
	/** Writing inside this thread. */
	threadRoot?: number;
	/** Who a reply without an @ goes to (shown above the box in a thread). */
	replyTo?: Bot;
	/** Smaller box for the side panel. */
	compact?: boolean;
}

interface Pick {
	key: string;
	name: string;
	bot?: Bot;
	hint: string;
}

/** The message box: Enter sends, @ suggests members, and while someone is talking the button stops them. */
export function Composer({ groupId, members, running, placeholder, direct, threadRoot, replyTo, compact }: ComposerProps) {
	const t = useT(M);
	const c = useT(C);
	const [draft, setDraft] = useState("");
	const [caret, setCaret] = useState(0);
	const [pick, setPick] = useState(0);
	const [sending, setSending] = useState(false);
	const [peopleOnly, setPeopleOnly] = useState(false);
	const input = useRef<HTMLTextAreaElement>(null);
	const disabled = members.length === 0;

	const mention = direct ? null : /(^|\s)@([^\s@]*)$/.exec(draft.slice(0, caret));
	const query = mention?.[2]?.toLowerCase();
	const suggestions = useMemo<Pick[]>(() => {
		if (query === undefined) return [];
		const list: Pick[] = members.filter((b) => b.name.toLowerCase().includes(query)).slice(0, 6).map((b) => ({ key: b.id, name: b.name, bot: b, hint: b.intro }));
		if (members.length > 1 && (!query || c("everyone").includes(query) || "all".startsWith(query))) list.push({ key: "all", name: c("everyone"), hint: c("everyoneHint") });
		return list;
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [members, query]);
	useEffect(() => setPick(0), [query]);

	const insert = (name: string) => {
		const before = draft.slice(0, caret).replace(/@([^\s@]*)$/, `@${name} `);
		const next = before + draft.slice(caret);
		setDraft(next);
		setCaret(before.length);
		requestAnimationFrame(() => {
			input.current?.focus();
			input.current?.setSelectionRange(before.length, before.length);
		});
	};

	const send = async () => {
		const text = draft.trim();
		if (!text || sending || disabled) return;
		setSending(true);
		const r = await groupsApi.send(groupId, text, { ...(threadRoot !== undefined ? { threadRoot } : {}), ...(peopleOnly ? { peopleOnly: true } : {}) });
		setSending(false);
		if (!r) return toast(t("failedAction"), "error");
		setDraft("");
		setCaret(0);
	};

	const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
		if (e.nativeEvent.isComposing) return;
		if (suggestions.length) {
			if (e.key === "ArrowDown" || e.key === "ArrowUp") {
				e.preventDefault();
				setPick((p) => (p + (e.key === "ArrowDown" ? 1 : suggestions.length - 1)) % suggestions.length);
				return;
			}
			if (e.key === "Enter" || e.key === "Tab") {
				e.preventDefault();
				const s = suggestions[pick];
				if (s) insert(s.name);
				return;
			}
		}
		if (e.key === "Enter" && !e.shiftKey) {
			e.preventDefault();
			void send();
		}
	};

	return (
		<div className={clsx("shrink-0", compact ? "px-3.5 pb-3.5" : "px-4 pb-4")}>
			<div className={clsx("relative mx-auto w-full", !compact && "max-w-3xl")}>
				{suggestions.length > 0 && (
					<div className="sheen absolute bottom-full left-0 z-10 mb-1.5 w-72 overflow-hidden rounded-xl border border-ink-700 bg-pop p-1">
						{suggestions.map((s, i) => (
							<button
								key={s.key}
								type="button"
								onMouseDown={(e) => {
									e.preventDefault();
									insert(s.name);
								}}
								className={clsx("flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-sm", i === pick ? "bg-ink-800 text-ink-100" : "text-ink-300 hover:bg-ink-850", s.key === "all" && "mt-1 border-t hairline pt-2")}
							>
								{s.bot ? <BotTile bot={s.bot} size="sm" /> : <span className="grid size-[22px] place-items-center rounded-[30%] bg-ink-800 text-xs text-ink-300">∗</span>}
								<span className="shrink-0">{s.name}</span>
								<span className="min-w-0 flex-1 truncate text-xs text-ink-500">{s.hint}</span>
								{s.bot && <span className="shrink-0 font-mono text-xs text-ink-500">{RUNTIME_LABEL[s.bot.runtime ?? "pi"]}</span>}
							</button>
						))}
					</div>
				)}
				<div className="flex items-end gap-2 rounded-2xl border hairline bg-ink-900/85 p-2.5 transition-colors focus-within:border-ember-500/50">
					<textarea
						ref={input}
						rows={1}
						value={draft}
						disabled={disabled}
						placeholder={disabled ? t("composerEmpty") : placeholder}
						onChange={(e) => {
							setDraft(e.target.value);
							setCaret(e.target.selectionStart);
						}}
						onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
						onKeyDown={onKey}
						className={clsx("max-h-48 min-h-9 flex-1 resize-none bg-transparent px-1.5 py-1.5 text-ink-100 placeholder:text-ink-500 focus:outline-none disabled:cursor-not-allowed", compact ? "text-base" : "text-lg")}
						style={{ fieldSizing: "content" } as CSSProperties}
					/>
					{running && (
						<button type="button" onClick={() => void groupsApi.stop(groupId)} aria-label={t("stop")} title={t("stop")} className="grid size-9 shrink-0 place-items-center rounded-full bg-ink-800 text-ink-200 hover:bg-ink-700">
							<Square className="size-3.5 fill-current" />
						</button>
					)}
					<button
						type="button"
						onClick={() => void send()}
						disabled={!draft.trim() || sending || disabled}
						aria-label={t("send")}
						className="grid size-9 shrink-0 place-items-center rounded-full bg-ember-500 text-white transition-opacity hover:bg-ember-400 disabled:opacity-30"
					>
						<ArrowUp className="size-4" />
					</button>
				</div>
				{threadRoot !== undefined && (
					<div className="mt-2 flex flex-wrap items-center gap-1.5 px-1 text-xs text-ink-500">
						{replyTo && !peopleOnly && (
							<span className="inline-flex items-center gap-1.5 rounded-full bg-ink-800 px-2 py-0.5 text-ink-300">
								<BotTile bot={replyTo} size="xs" badge={false} />
								{c("replyTo", { name: replyTo.name })}
							</span>
						)}
						<button
							type="button"
							onClick={() => setPeopleOnly((v) => !v)}
							title={c("peopleOnlyHint")}
							className={clsx("rounded-full px-2 py-0.5 transition-colors", peopleOnly ? "bg-ember-500/15 text-ember-300" : "bg-ink-800 text-ink-300 hover:text-ink-100")}
						>
							{c("peopleOnly")}
						</button>
					</div>
				)}
			</div>
		</div>
	);
}
