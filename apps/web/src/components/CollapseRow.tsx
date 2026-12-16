import clsx from "clsx";
import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";

interface CollapseRowProps {
	open: boolean;
	onToggle: () => void;
	/** id of the region this row shows and hides. */
	controls: string;
	/** Left side of the row. */
	children: ReactNode;
	/** Right side of the row, before the chevron. */
	hint?: ReactNode;
	/** A control placed right after the title (a button cannot hold another button, so the row is split around it). */
	titleAddon?: ReactNode;
	className?: string;
}

/** A one-line button that expands or collapses a region below it; the chevron turns when open. */
export function CollapseRow({ open, onToggle, controls, children, hint, titleAddon, className }: CollapseRowProps) {
	if (titleAddon != null) {
		return (
			<div className={clsx("group/row flex w-full items-center gap-1.5 text-xs text-ink-400", className)}>
				<button type="button" onClick={onToggle} aria-expanded={open} aria-controls={controls} className="min-w-0 truncate text-left transition-colors group-hover/row:text-ink-100">
					{children}
				</button>
				{titleAddon}
				<button type="button" onClick={onToggle} tabIndex={-1} aria-hidden className="flex min-w-0 flex-1 items-center justify-end gap-2 self-stretch transition-colors group-hover/row:text-ink-100">
					{hint != null && <span className="shrink-0 font-mono text-ink-300">{hint}</span>}
					<ChevronRight className={clsx("size-3.5 shrink-0 transition-transform", open && "rotate-90")} />
				</button>
			</div>
		);
	}
	return (
		<button
			type="button"
			onClick={onToggle}
			aria-expanded={open}
			aria-controls={controls}
			className={clsx("flex w-full items-center gap-2 text-left text-xs text-ink-400 transition-colors hover:text-ink-100", className)}
		>
			<span className="min-w-0 flex-1 truncate">{children}</span>
			{hint != null && <span className="shrink-0 font-mono text-ink-300">{hint}</span>}
			<ChevronRight className={clsx("size-3.5 shrink-0 transition-transform", open && "rotate-90")} />
		</button>
	);
}
