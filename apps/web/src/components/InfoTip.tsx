import clsx from "clsx";
import { Info } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";

/**
 * Open state of one info bubble. Attach `ref` to an element holding both the icon and the bubble: a press outside it,
 * or Escape, closes the bubble. Escape is taken before the surrounding popover sees it, so it closes only the bubble.
 */
export function useInfoTip() {
	const [open, setOpen] = useState(false);
	const ref = useRef<HTMLDivElement>(null);
	const toggle = useCallback(() => setOpen((v) => !v), []);
	useEffect(() => {
		if (!open) return;
		const away = (e: MouseEvent) => {
			if (!ref.current?.contains(e.target as Node)) setOpen(false);
		};
		const esc = (e: KeyboardEvent) => {
			if (e.key !== "Escape") return;
			e.stopPropagation();
			setOpen(false);
		};
		document.addEventListener("mousedown", away);
		document.addEventListener("keydown", esc, true);
		return () => {
			document.removeEventListener("mousedown", away);
			document.removeEventListener("keydown", esc, true);
		};
	}, [open]);
	return { open, toggle, ref };
}

interface InfoTipProps {
	/** Accessible name of the icon button, e.g. the section title. */
	label: string;
	open: boolean;
	onToggle: () => void;
	/** id of the bubble this icon shows and hides. */
	bubbleId: string;
	className?: string;
}

/** Small info icon that sits next to a section title; click, Enter or Space toggles the bubble. */
export function InfoTip({ label, open, onToggle, bubbleId, className }: InfoTipProps) {
	return (
		<button
			type="button"
			onClick={onToggle}
			aria-label={label}
			aria-expanded={open}
			aria-controls={bubbleId}
			className={clsx(
				"inline-flex shrink-0 items-center rounded-full text-ink-500 outline-none transition-colors hover:text-ink-200 focus-visible:ring-1 focus-visible:ring-ember-400/60",
				open && "text-ink-200",
				className,
			)}
		>
			<Info className="size-3.5" />
		</button>
	);
}

interface InfoBubbleProps {
	id: string;
	open: boolean;
	children: ReactNode;
}

/** The explanation, shown inline below the title row so it stays inside a scrolling popover. */
export function InfoBubble({ id, open, children }: InfoBubbleProps) {
	if (!open) return null;
	return (
		<div id={id} role="note" className="mt-1.5 animate-fade rounded-lg border hairline bg-ink-850 px-2.5 py-2 text-xs leading-snug font-normal text-ink-400">
			{children}
		</div>
	);
}
