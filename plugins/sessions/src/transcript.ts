// A chat as turns of plain-text lines: what the two tools page through and search.
import { type ChatMessage, renderTranscript } from "@bambao/protocol";

export const OUTPUT_CHARS = 20_000;
const TOOL_RESULT_CHARS = 300;
const SUMMARY_CHARS = 4_000;
const OVERVIEW_TURNS = 5;
const SNIPPET_BEFORE = 80;
const SNIPPET_AFTER = 220;

export interface Transcript {
	/** One entry per turn (a user message and everything that answered it), oldest first. */
	turns: string[][];
	/** The latest compaction summary, when the chat was ever compacted. */
	summary?: string;
}

/** What these tools returned is another chat's text; keeping it would make one remark turn up in every chat that read it. */
const isEcho = (m: ChatMessage): boolean => m.role === "toolResult" && /(^|__)session_(read|search)$/.test(m.toolName);

export function toTranscript(messages: readonly ChatMessage[]): Transcript {
	const turns: string[][] = [];
	let summary: string | undefined;
	for (const m of messages) {
		if (isEcho(m)) continue;
		if (m.role === "compactionSummary") summary = (m as { summary?: string }).summary;
		const lines = renderTranscript([m], { totalChars: Number.MAX_SAFE_INTEGER, toolResultChars: TOOL_RESULT_CHARS });
		if (m.role === "user" || !turns.length) turns.push(lines);
		else turns[turns.length - 1]!.push(...lines);
	}
	return { turns: turns.filter((t) => t.length), ...(summary ? { summary } : {}) };
}

/** Keeps the start (what was asked) and the end (what came of it). */
function clipMiddle(text: string, max: number): string {
	if (text.length <= max) return text;
	const head = Math.floor(max / 3);
	return `${text.slice(0, head)}\n[… ${text.length - max} characters of this turn omitted …]\n${text.slice(text.length - (max - head))}`;
}

const block = (turns: readonly string[][], index: number, max: number): string => `## Turn ${index + 1}\n${clipMiddle(turns[index]!.join("\n"), max)}`;

/** A turn cut at line boundaries into pieces that each fit one reply; `starts[i]` is the piece line `i` begins in. */
function partsOf(lines: readonly string[]): { parts: string[]; starts: number[] } {
	const parts: string[] = [""];
	const starts: number[] = [];
	for (const line of lines) {
		if (parts.at(-1) && parts.at(-1)!.length + line.length + 1 > OUTPUT_CHARS) parts.push("");
		starts.push(parts.length - 1);
		for (let at = 0; at < line.length; at += OUTPUT_CHARS) {
			if (at > 0) parts.push("");
			parts[parts.length - 1] += `${parts.at(-1) ? "\n" : ""}${line.slice(at, at + OUTPUT_CHARS)}`;
		}
	}
	return { parts, starts };
}

/** One piece of a turn too long for a single reply. */
function renderPart(t: Transcript, turn: number, parts: readonly string[], part: number): string {
	const total = t.turns.length;
	if (part > parts.length) return `Turn ${turn} has ${parts.length} parts; there is no part ${part}.`;
	const next = part < parts.length ? `Continue with from=${turn} part=${part + 1}.` : turn < total ? `Continue with from=${turn + 1}.` : "End of the chat.";
	return `## Turn ${turn}, part ${part} of ${parts.length}\n${parts[part - 1]}\n\n[${total} turns in all. ${next}]`;
}

/** Turns `from`.. (numbered from 1), as many of `count` as fit; a turn longer than that is read part by part. */
export function renderTurns(t: Transcript, from: number, count: number, part = 1): string {
	const total = t.turns.length;
	if (from > total) return `The chat has ${total} turns; nothing starts at turn ${from}.`;
	const long = partsOf(t.turns[from - 1]!).parts;
	if (long.length > 1 || part > 1) return renderPart(t, from, long, part);
	const out: string[] = [];
	const end = Math.min(total, from - 1 + count);
	let used = 0;
	let i = from - 1;
	for (; i < end; i++) {
		const text = `## Turn ${i + 1}\n${t.turns[i]!.join("\n")}`;
		if (out.length && used + text.length > OUTPUT_CHARS) break;
		out.push(text);
		used += text.length;
	}
	if (i < total) out.push(`[${total} turns in all. Continue with from=${i + 1}.]`);
	return out.join("\n\n");
}

export function renderOverview(t: Transcript): string {
	const total = t.turns.length;
	const out = [`${total} turns in all.`];
	if (t.summary) out.push(`Latest compaction summary:\n${clipMiddle(t.summary, SUMMARY_CHARS)}`);
	const first = Math.max(0, total - OVERVIEW_TURNS);
	for (let i = first; i < total; i++) out.push(block(t.turns, i, Math.floor((OUTPUT_CHARS - SUMMARY_CHARS) / OVERVIEW_TURNS)));
	if (first > 0) out.push(`[Earlier turns: read them with from=1..${first}, or find them with session_search.]`);
	return out.join("\n\n");
}

export interface Hit {
	turn: number;
	/** Set when the turn is read in parts. */
	part?: number;
	snippet: string;
}

export const terms = (query: string): string[] => query.toLowerCase().split(/\s+/).filter(Boolean);

/** Lines holding every term, newest turn first. */
export function findHits(t: Transcript, wanted: readonly string[], limit: number): Hit[] {
	const out: Hit[] = [];
	if (!wanted.length) return out;
	for (let i = t.turns.length - 1; i >= 0 && out.length < limit; i--) {
		const { parts, starts } = partsOf(t.turns[i]!);
		for (const [n, line] of t.turns[i]!.entries()) {
			const lower = line.toLowerCase();
			if (!wanted.every((w) => lower.includes(w))) continue;
			const at = lower.indexOf(wanted[0]!);
			const start = Math.max(0, at - SNIPPET_BEFORE);
			const end = Math.min(line.length, at + SNIPPET_AFTER);
			const part = parts.length > 1 ? { part: starts[n]! + 1 } : {};
			out.push({ turn: i + 1, ...part, snippet: `${start > 0 ? "…" : ""}${line.slice(start, end).replace(/\s+/g, " ")}${end < line.length ? "…" : ""}` });
			if (out.length >= limit) break;
		}
	}
	return out;
}
