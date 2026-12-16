import clsx from "clsx";
import { type ChatMessage, type PromptMark, promptMarks } from "@bambao/protocol";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { defineMessages, useT } from "../lib/i18n.ts";
import { fetchPrompts } from "../lib/store.ts";

const M = defineMessages({
	zh: { label: "消息导航", nth: "第 {n} 条", image: "[图片]", file: "[文件] {x}", empty: "（空消息）" },
	en: { label: "Message navigation", nth: "Message {n}", image: "[Image]", file: "[File] {x}", empty: "(empty message)" },
});

interface Entry {
	/** Absolute index of the user message in the whole conversation (matches `data-turn-at` in the list). */
	at: number;
	text: string;
}

/** Gemini/DeepSeek-style rail of ticks on the left of the chat, one per prompt: hover shows what was sent, click jumps there. */
export function MessageTimeline({ sessionId, messages, offset, scroller, onJump }: { sessionId: string; messages: ChatMessage[]; offset: number; scroller: HTMLElement | null; onJump: (at: number) => void }) {
	const t = useT(M);
	// Only the latest turns are loaded; the prompts before them come from the server in short, so the rail covers the whole chat.
	const [earlier, setEarlier] = useState<PromptMark[]>([]);
	const needEarlier = offset > 0;
	useEffect(() => {
		if (!needEarlier) return;
		let alive = true;
		void fetchPrompts(sessionId).then((all) => {
			if (alive && all) setEarlier(all);
		});
		return () => {
			alive = false;
		};
	}, [sessionId, needEarlier]);
	const entries = useMemo<Entry[]>(() => {
		const marks = [...earlier.filter((p) => p.at < offset), ...promptMarks(messages, offset)];
		return marks.map((p) => {
			const extra = [p.images ? t("image") : "", ...p.files.map((x) => t("file", { x }))].filter(Boolean).join(" ");
			const body = [p.goal ? "/goal" : p.skill !== undefined ? `/skill:${p.skill}` : "", p.text, extra].filter(Boolean).join(" ");
			return { at: p.at, text: body || t("empty") };
		});
	}, [earlier, messages, offset, t]);

	const [active, setActive] = useState<number | null>(null);
	const [hover, setHover] = useState<{ at: number; top: number } | null>(null);
	const box = useRef<HTMLDivElement>(null);
	const list = useRef<HTMLDivElement>(null);

	// Which prompt the reader is at: the last one whose top has passed a third of the view.
	useEffect(() => {
		if (!scroller) return;
		let frame = 0;
		const measure = () => {
			frame = 0;
			const turns = scroller.querySelectorAll<HTMLElement>("[data-turn-at]");
			if (!turns.length) return setActive(null);
			const line = scroller.getBoundingClientRect().top + scroller.clientHeight / 3;
			let hit = Number(turns[0]?.dataset.turnAt);
			for (const el of Array.from(turns)) {
				if (el.getBoundingClientRect().top > line) break;
				hit = Number(el.dataset.turnAt);
			}
			// At the very end the last prompt counts even when its answer is too short to push it past the line.
			if (scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 4) hit = Number(turns[turns.length - 1]?.dataset.turnAt);
			setActive(hit);
		};
		const schedule = () => {
			frame ||= requestAnimationFrame(measure);
		};
		schedule();
		scroller.addEventListener("scroll", schedule, { passive: true });
		return () => {
			cancelAnimationFrame(frame);
			scroller.removeEventListener("scroll", schedule);
		};
	}, [scroller, entries.length]);

	// Keep the current tick visible when there are more ticks than fit.
	useLayoutEffect(() => {
		const el = list.current?.querySelector<HTMLElement>(`[data-tick="${active}"]`);
		const l = list.current;
		if (!el || !l || l.scrollHeight <= l.clientHeight) return;
		const top = el.offsetTop - l.clientHeight / 2 + el.offsetHeight / 2;
		l.scrollTo({ top, behavior: "smooth" });
	}, [active]);

	if (entries.length < 2) return null;
	const shown = hover ? entries.find((e) => e.at === hover.at) : undefined;
	const nth = shown ? entries.indexOf(shown) + 1 : 0;

	return (
		<div ref={box} className="group/rail absolute top-1/2 left-0 z-[6] -translate-y-1/2 max-md:hidden" onMouseLeave={() => setHover(null)}>
			<nav aria-label={t("label")} ref={list} className="flex max-h-[min(60vh,28rem)] flex-col overflow-y-auto py-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
				{entries.map((e) => {
					const on = e.at === active;
					const hot = e.at === hover?.at;
					return (
						<button
							key={e.at}
							type="button"
							data-tick={e.at}
							aria-label={e.text}
							aria-current={on ? "location" : undefined}
							onClick={() => onJump(e.at)}
							onMouseEnter={(ev) => {
								const b = box.current?.getBoundingClientRect();
								const r = ev.currentTarget.getBoundingClientRect();
								if (b) setHover({ at: e.at, top: r.top - b.top + r.height / 2 });
							}}
							onFocus={(ev) => {
								const b = box.current?.getBoundingClientRect();
								const r = ev.currentTarget.getBoundingClientRect();
								if (b) setHover({ at: e.at, top: r.top - b.top + r.height / 2 });
							}}
							onBlur={() => setHover(null)}
							// 20px wide at the very left edge: it always fits in the column's own side padding, so it never covers the text.
							className="flex h-3.5 w-5 shrink-0 items-center rounded-sm pl-1.5 outline-none focus-visible:ring-1 focus-visible:ring-ember-400/60"
						>
							<span
								className={clsx(
									"block h-[2px] rounded-full transition-[width,background-color] duration-150",
									hot ? "w-3.5 bg-ember-400" : on ? "w-3 bg-ink-200" : "w-2 bg-ink-500 group-hover/rail:w-2.5 group-hover/rail:bg-ink-400",
								)}
							/>
						</button>
					);
				})}
			</nav>
			{shown && hover && (
				<div
					role="tooltip"
					style={{ top: hover.top }}
					className="pointer-events-none absolute left-7 z-20 w-72 -translate-y-1/2 animate-fade rounded-xl border border-ink-700 bg-pop px-3 py-2 shadow-[0_4px_20px_rgb(0_0_0/0.22)]"
				>
					<div className="mb-0.5 text-xs text-ink-500">{t("nth", { n: nth })}</div>
					<div className="line-clamp-4 text-sm text-ink-100 [overflow-wrap:anywhere]">{shown.text}</div>
				</div>
			)}
		</div>
	);
}
