/**
 * What a FreeHand chat (PI only) reports about the model managing its own context, so the UI can show it:
 * tidy rows in the chat (mockup A1/A2), "已移出上下文" / "已改写" marks on messages (B) and the summary in the
 * context popover (C). See docs/mockups/freehand-visibility.html.
 */

/** Points at a chat message the way the UI holds it (role + timestamp, as in `MessageRef` without the index). */
export interface FreehandMessageRef {
	role: string;
	timestamp: number;
}

export interface FreehandRemoved {
	ref: FreehandMessageRef;
	/** One line, e.g. "npm install 输出" or the start of the text. */
	excerpt: string;
	/** Estimated tokens the message held in the context. */
	tokens: number;
}

export interface FreehandRewritten {
	ref: FreehandMessageRef;
	/** Start of the text before the edit. */
	before: string;
	/** What the model sees now (full text, the UI truncates). */
	after: string;
	tokensBefore: number;
	tokensAfter: number;
}

/** One time the model edited its context (all edits applied at one turn boundary). */
export interface FreehandTidy {
	id: string;
	/** The message after which the tidy row is shown: the last message of the step that made the edit. */
	anchor: FreehandMessageRef;
	at: number;
	removed: FreehandRemoved[];
	rewritten: FreehandRewritten[];
	/** Context tokens just before and just after the edit. */
	contextBefore: number;
	contextAfter: number;
	/**
	 * Estimated tokens the first model call after the tidy writes to the prompt cache again: everything from the earliest
	 * edited message to the end of the context, after the edit. Absent in tidies recorded before it was tracked.
	 */
	rebuildTokens?: number;
}

/** One model call: the context size it was sent. */
export interface FreehandPoint {
	turn: number;
	tokens: number;
	/** A tidy happened right before this call. */
	tidied: boolean;
}

export interface FreehandReport {
	tidies: FreehandTidy[];
	series: FreehandPoint[];
	/** Estimated input tokens not sent because of the edits: each tidy's freed tokens times the model calls after it. */
	savedTokens: number;
	/**
	 * Net estimate in USD: the freed tokens of each later call at that call's cache-read price, minus each tidy's cost of
	 * re-caching what follows the edit. May be negative while a tidy has not paid back yet; absent when no price is known.
	 */
	savedUsd?: number;
	/** The status line the model sees each turn. */
	statusLine: string;
	contextWindow: number;
}
