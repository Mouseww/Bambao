// Cuts Markdown into pieces that can be parsed one by one with the same result as parsing the whole text. A streamed reply
// then only parses its last piece again on each update, instead of everything written so far.
//
// The rule is cautious: a cut is made only before a line that starts at column 0 after a blank line, because such a line
// ends every list, quote, table, indented code block and paragraph above it. What can still reach across is handled below:
// top-level fences, lists that go on, HTML blocks that contain blank lines, and definitions. In doubt, pieces stay together.

const LINE = /[^\r\n]*(?:\r\n|\n|\r|$)/g;
const BLANK = /^[ \t]*$/;
const TRAILING_BLANK = /(?:(?:\r\n|\n|\r)[ \t]*)+$/;
const FENCE = /^( {0,3})(`{3,}(?=[^`]*$)|~{3,})/;
const LIST_ITEM = /^( {0,3})([-+*]|\d{1,9}[.)])( {1,4}(?! )|[ \t]|$)/;
/** `* * *` looks like a list item but is a rule. */
const RULE = /^ {0,3}([-*_])[ \t]*(?:\1[ \t]*){2,}$/;
/** These run to their own end marker, across blank lines. */
const LONG_HTML = /^ {0,3}<(?:(?:script|pre|style|textarea)(?:[\s>]|$)|!--|\?|![a-z]|!\[CDATA\[)/i;
/** Link references and footnotes: they change blocks anywhere in the text. */
const DEFINITION = "]:";

interface Fence {
	mark: string;
	length: number;
}

function closes(line: string, fence: Fence): boolean {
	const end = /^ {0,3}(`+|~+)[ \t]*$/.exec(line)?.[1];
	return end !== undefined && end.startsWith(fence.mark) && end.length >= fence.length;
}

/** The pieces in order. Blank lines between two pieces are left out: at the end of a text they could end up inside an unclosed code block. */
export function splitMarkdown(text: string): string[] {
	const starts: number[] = [0];
	let fence: Fence | null = null;
	/** Column where the content of the current outermost list item starts; null outside lists. */
	let listContent: number | null = null;
	let afterBlank = false;
	let seenText = false;

	for (const match of text.matchAll(LINE)) {
		const line = match[0].replace(/[\r\n]+$/, "");
		if (fence) {
			if (closes(line, fence)) fence = null;
			afterBlank = false;
			continue;
		}
		if (BLANK.test(line)) {
			afterBlank = true;
			continue;
		}
		if (line.includes(DEFINITION)) return [text];

		const item = RULE.test(line) ? null : LIST_ITEM.exec(line);
		const atMargin = !/^[ \t]/.test(line);
		// An item after a list may belong to that list, even across blank lines.
		if (afterBlank && atMargin && seenText && !(item && listContent !== null)) {
			starts.push(match.index);
			listContent = null;
		}
		afterBlank = false;
		seenText = true;

		// The rest stays one piece: where such a block ends is not worth working out.
		if (LONG_HTML.test(line)) break;

		const indent = /^ */.exec(line)?.[0].length ?? 0;
		const inItem = listContent !== null && indent >= listContent;
		if (inItem) continue;
		const open = FENCE.exec(line)?.[2];
		if (open) {
			fence = { mark: open.charAt(0), length: open.length };
			listContent = null;
		} else if (item) listContent = indent + (item[2]?.length ?? 0) + Math.max(1, item[3]?.length ?? 1);
	}
	return starts.map((start, i) => {
		const next = starts[i + 1];
		return next === undefined ? text.slice(start) : text.slice(start, next).replace(TRAILING_BLANK, "");
	});
}
