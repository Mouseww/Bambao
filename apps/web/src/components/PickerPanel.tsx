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

/**
 * The panel of a composer picker (model, permission, agent, mode). It is portalled to <body> and fixed to the window, so a
 * side panel next to a narrow chat column can never paint over it and no ancestor can clip it. A desktop shows it above
 * its button, kept inside the window; a phone shows it as a bottom sheet over a dimmed page, at most 70% of the screen.
 */
export function PickerPanel({ onClose, anchor, align = "start", widthClass, children }: PickerPanelProps) {
	const phone = useIsMobile();
	const panel = useRef<HTMLDivElement>(null);
	const [place, setPlace] = useState<{ left: number; bottom: number } | null>(null);

	useLayoutEffect(() => {
		if (phone) return;
		const el = anchor.current;
		const box = panel.current;
		if (!el || !box) return;
		const r = el.getBoundingClientRect();
		const w = box.offsetWidth;
		const left = align === "end" ? r.right - w : r.left;
		setPlace({ left: Math.max(EDGE, Math.min(left, window.innerWidth - w - EDGE)), bottom: window.innerHeight - r.top + EDGE });
	}, [phone, anchor, align]);

	if (!phone) {
		return createPortal(
			<div
				ref={panel}
				data-floating-menu
				style={place ? { left: place.left, bottom: place.bottom } : { left: 0, bottom: 0, visibility: "hidden" }}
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
