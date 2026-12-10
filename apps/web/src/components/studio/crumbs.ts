import { useSyncExternalStore } from "react";

/** What the title bar shows while the creation page is open: the work and the page inside it. */
export interface StudioCrumbs {
	work: string;
	section: string;
	/** The chapter, page or clip a section pane has open; empty when the section shows no single item. */
	page: string;
}

const EMPTY: StudioCrumbs = { work: "", section: "", page: "" };
let current: StudioCrumbs = EMPTY;
const listeners = new Set<() => void>();

function update(patch: Partial<StudioCrumbs>): void {
	const next = { ...current, ...patch };
	if (next.work === current.work && next.section === current.section && next.page === current.page) return;
	current = next;
	for (const fn of listeners) fn();
}

/** Called by the studio page for the work and section; pass undefined when it closes. */
export function setStudioCrumbs(next: Pick<StudioCrumbs, "work" | "section"> | undefined): void {
	update(next ?? EMPTY);
}

/** Called by a section pane for its open item; clears itself when the pane goes away. */
export function setStudioPage(page: string): void {
	update({ page });
}

export function useStudioCrumbs(): StudioCrumbs {
	return useSyncExternalStore(
		(fn) => {
			listeners.add(fn);
			return () => listeners.delete(fn);
		},
		() => current,
	);
}
