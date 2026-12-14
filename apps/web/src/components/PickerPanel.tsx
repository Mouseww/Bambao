import clsx from "clsx";
import { type ReactNode, type RefObject, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useIsMobile } from "../lib/viewport.ts";

interface PickerPanelProps {
	/** Closes the picker; the backdrop of a phone's sheet calls it. */
	onClose: () => void;
	/** The element the panel hangs from (the picker's wrapper). */
	anchor: RefObject<HTMLElement | null>;
	/** Which edge of the anchor a desktop panel lines up with. */
	align?: "start" | "end";
	/** Width of a desktop panel, as a Tailwind class. */
	widthClass: string;
	children: ReactNode;
}

const EDGE = 8;
/** Never squeeze a panel below this, so the search box and the slider stay usable. */
const MIN_HEIGHT = 200;
/** Room kept free at the top of the window for the app's top bar, which would otherwise cover the top of a tall panel. */
const TOP_SAFE = 56;

/**
 * The panel of a composer picker (model, permission, agent, mode). It is portalled to <body> and fixed to the window, so a
 * side panel next to a narrow chat column can never paint over it and no ancestor can clip it. A desktop shows it above
 * its button (below it when the window is too short), sized to fit inside the window; a phone shows it as a bottom sheet over a dimmed page, at most 70% of the screen.
 */
export function PickerPanel({ onClose, anchor, align = "start", widthClass, children }: PickerPanelProps) {
	const phone = useIsMobile();
	const panel = useRef<HTMLDivElement>(null);
	const [place, setPlace] = useState<{ left: number; bottom?: number; top?: number; maxHeight: number } | null>(null);

	useLayoutEffect(() => {
		if (phone) return;
		const place = () => {
			const el = anchor.current;
			const box = panel.current;
			if (!el || !box) return;
			const r = el.getBoundingClientRect();
			box.style.maxHeight = "";
			const w = box.offsetWidth;
			const h = box.offsetHeight;
			const left = align === "end" ? r.right - w : r.left;
			const x = Math.max(EDGE, Math.min(left, window.innerWidth - w - EDGE));
			const cap = window.innerHeight * 0.8;
			const above = Math.min(r.top - EDGE - TOP_SAFE, cap);
			const below = Math.min(window.innerHeight - r.bottom - EDGE * 2, cap);
			// Prefer opening upward; when the window is too short for that, open downward if there is more room, and
			// either way shrink the panel to the room it has, so its list scrolls instead of running off the screen.
			if (h <= above || above >= below) setPlace({ left: x, bottom: window.innerHeight - r.top + EDGE, maxHeight: Math.max(above, MIN_HEIGHT) });
			else setPlace({ left: x, top: r.bottom + EDGE, maxHeight: Math.max(below, MIN_HEIGHT) });
		};
		place();
		window.addEventListener("resize", place);
		return () => window.removeEventListener("resize", place);
	}, [phone, anchor, align]);

	if (!phone) {
		return createPortal(
			<div
				ref={panel}
				data-floating-menu
				style={place ? { left: place.left, bottom: place.bottom, top: place.top, maxHeight: place.maxHeight } : { left: 0, bottom: 0, visibility: "hidden" }}
				className={clsx("fixed z-50 flex max-h-[80dvh] max-w-[calc(100vw-1rem)] animate-rise flex-col overflow-hidden rounded-xl border border-ink-700 bg-pop sheen", widthClass)}
			>
				{children}
			</div>,
			document.body,
		);
	}
	return createPortal(
		<>
			<div data-floating-menu className="fixed inset-0 z-50 bg-black/30" onClick={onClose} aria-hidden />
			<div data-floating-menu className="fixed inset-x-0 bottom-0 z-50 flex max-h-[70dvh] animate-rise flex-col overflow-hidden rounded-t-2xl border-t border-ink-700 bg-pop pb-[env(safe-area-inset-bottom)] sheen">
				<div className="mx-auto mt-2 mb-1 h-1 w-9 shrink-0 rounded-full bg-ink-700" aria-hidden />
				{children}
			</div>
		</>,
		document.body,
	);
}
