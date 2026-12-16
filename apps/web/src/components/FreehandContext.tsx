import type { FreehandMessageRef, FreehandReport } from "@bambao/protocol";
import { createContext, useContext } from "react";
import { type FreehandMarks, refKey } from "../lib/freehand.ts";
import { useStore } from "../lib/store.ts";

export interface FreehandView {
	marks: FreehandMarks;
	/** Message key of each assistant content block (turns are drawn with their rounds merged). */
	owners: WeakMap<object, string>;
}

/** No block lookup: the list sets this, each turn fills in its own blocks. */
export const NO_OWNERS: WeakMap<object, string> = new WeakMap();

/** Set by the message list when the open chat has FreeHand tidies; null otherwise. */
export const FreehandViewContext = createContext<FreehandView | null>(null);

export type FreehandMark = { kind: "removed" } | { kind: "rewritten"; after: string } | null;

function markOf(view: FreehandView | null, key: string | undefined): FreehandMark {
	if (!view || !key) return null;
	if (view.marks.removed.has(key)) return { kind: "removed" };
	const after = view.marks.rewritten.get(key);
	return after === undefined ? null : { kind: "rewritten", after };
}

/** The mark of a whole message (user bubble, tool result). */
export function useMessageMark(ref: FreehandMessageRef | undefined): FreehandMark {
	const view = useContext(FreehandViewContext);
	return markOf(view, ref ? refKey(ref) : undefined);
}

/** The mark of an assistant content block, through the message that holds it. */
export function useBlockMark(block: object | undefined): FreehandMark {
	const view = useContext(FreehandViewContext);
	return markOf(view, block ? view?.owners.get(block) : undefined);
}

/** The open chat's FreeHand report, if it has one. */
export function useFreehandReport(): FreehandReport | undefined {
	return useStore((s) => (s.session ? s.freehand[s.session.id] : undefined));
}
