import clsx from "clsx";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { clip } from "../lib/freehand.ts";
import { defineMessages, useT } from "../lib/i18n.ts";
import { usePrefs } from "../lib/prefs.ts";
import { type FreehandMark, useBlockMark } from "./FreehandContext.tsx";
import { TrailingContext } from "./Markdown.tsx";
import { Badge } from "./ui.tsx";

const M = defineMessages({
	zh: { removed: "已移出上下文", rewritten: "已改写", seesNow: "模型现在看到的版本：" },
	en: { removed: "Out of context", rewritten: "Rewritten", seesNow: "What the model sees now:" },
});

/** The rewritten text is shown in short; the card in the chat's tidy row has all of it. */
const TOOLTIP_CHARS = 240;

/** Room the tooltip needs above the badge (its height plus the gap); with less it opens below. */
const TOOLTIP_ROOM = 130;

/** The tooltip's width (w-72) in px. */
const TOOLTIP_WIDTH = 288;

/** Right edge of the nearest ancestor that clips horizontally (the chat scroller), or the window. */
function clipRight(el: HTMLElement): number {
	for (let node = el.parentElement; node; node = node.parentElement) {
		const { overflowX } = getComputedStyle(node);
		if (overflowX !== "visible") return node.getBoundingClientRect().right;
	}
	return window.innerWidth;
}

/** "已移出上下文" or "已改写" (mockup B); the rewritten one shows the model's version on hover or focus. */
export function FreehandMarkBadge({ mark }: { mark: Exclude<FreehandMark, null> }) {
	const t = useT(M);
	const [hover, setHover] = useState(false);
	const [below, setBelow] = useState(false);
	const [alignRight, setAlignRight] = useState(false);
	if (mark.kind === "removed") return <Badge>{t("removed")}</Badge>;
	const show = (el: HTMLElement) => {
		const rect = el.getBoundingClientRect();
		setBelow(rect.top < TOOLTIP_ROOM);
		setAlignRight(rect.left + TOOLTIP_WIDTH > clipRight(el));
		setHover(true);
	};
	return (
		// Focusable so keyboard readers get the same tooltip as the pointer.
		<span
			tabIndex={0}
			className="relative inline-flex align-middle outline-none focus-visible:rounded-full focus-visible:ring-1 focus-visible:ring-ember-400/60"
			onMouseEnter={(e) => show(e.currentTarget)}
			onMouseLeave={() => setHover(false)}
			onFocus={(e) => show(e.currentTarget)}
			onBlur={() => setHover(false)}
		>
			<Badge>{t("rewritten")}</Badge>
			{hover && (
				<span role="tooltip" className={clsx("pointer-events-none absolute z-20 block w-72 animate-fade rounded-xl border border-ink-700 bg-pop px-3 py-2 shadow-[0_4px_20px_rgb(0_0_0/0.22)]", below ? "top-full mt-1.5" : "bottom-full mb-1.5", alignRight ? "right-0" : "left-0")}>
						<span className="mb-0.5 block text-xs text-ink-500">{t("seesNow")}</span>
					<span className="line-clamp-4 block text-sm text-ink-100 [overflow-wrap:anywhere]">{clip(mark.after, TOOLTIP_CHARS)}</span>
				</span>
			)}
		</span>
	);
}

/**
 * Written text with its mark right after the last line, as in mockup B. The Markdown puts the badge inside its last
 * paragraph, which keeps its normal spacing; a text ending in a list or code block gets the badge on the line below.
 */
/** Assistant text with its FreeHand mark, in the detailed view only (the calm view has the tidy row instead). */
export function MarkedBlock({ block, children }: { block: object; children: ReactNode }) {
	const detailed = usePrefs((p) => p.showThinking);
	const mark = useBlockMark(block);
	return <MarkedText mark={detailed ? mark : null}>{children}</MarkedText>;
}

export function MarkedText({ mark, children }: { mark: FreehandMark; children: ReactNode }) {
	const box = useRef<HTMLDivElement>(null);
	const [inline, setInline] = useState(true);
	// The Markdown puts the badge into its last paragraph; a text that ends in a list or code block has none, so it goes below.
	useLayoutEffect(() => {
		const placed = box.current?.querySelector("[data-trailing-mark]") != null;
		setInline(placed);
	});
	if (!mark) return <>{children}</>;
	const badge = <FreehandMarkBadge mark={mark} />;
	return (
		<div ref={box} className={clsx(mark.kind === "removed" && "[&>.prose-forge]:opacity-50")}>
			<TrailingContext.Provider value={badge}>{children}</TrailingContext.Provider>
			{!inline && <div className="mt-1">{badge}</div>}
		</div>
	);
}
