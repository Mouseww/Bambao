import clsx from "clsx";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import { useIsMobile } from "../lib/viewport.ts";

interface PickerPanelProps {
	/** Closes the picker; a phone's backdrop calls it. */
	onClose: () => void;
	/** Placement and width on a desktop, where the panel hangs above its button. */
	desktopClass: string;
	children: ReactNode;
}

/**
 * The panel of a composer picker (model, permission). A desktop shows it above its button; a phone shows it as a bottom
 * sheet over a dimmed page, at most 70% of the screen, so it can never be cut by the header or covered by the row it
 * came from. The sheet is portalled to <body>: no ancestor can clip or re-anchor it.
 */
export function PickerPanel({ onClose, desktopClass, children }: PickerPanelProps) {
	const phone = useIsMobile();
	if (!phone) {
		return <div className={clsx("absolute bottom-full z-40 mb-2 flex animate-rise flex-col overflow-hidden rounded-xl border border-ink-700 bg-pop sheen", desktopClass)}>{children}</div>;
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
