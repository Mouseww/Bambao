// `/` in the composer: the command being typed at the very start of the box, and what picking one does to the text.

/**
 * The command name under the caret: `/` is the first character of the box and nothing but whitespace (or the end)
 * follows the caret, so text already written after it does not stop the list from opening.
 */
export function slashTrigger(text: string, caret: number): string | undefined {
	const query = /^\/(\S*)$/.exec(text.slice(0, caret))?.[1];
	return query !== undefined && /^(\s|$)/.test(text.slice(caret)) ? query : undefined;
}

/** Puts the picked command in place of the typed one, keeping whatever was written after it. */
export function applySlash(text: string, caret: number, name: string): { text: string; caret: number } {
	const head = `/${name} `;
	return { text: head + text.slice(caret).replace(/^[ \t]/, ""), caret: head.length };
}
