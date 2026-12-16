// Pure helpers for showing FreeHand context tidies (docs/mockups/freehand-visibility.html): numbers, the
// message lookup the chat marks are drawn from, where each tidy row goes, and the sparkline in the context popover.
import type { ChatMessage, ContextMode, FreehandMessageRef, FreehandPoint, FreehandReport, FreehandTidy, RuntimeKind } from "@bambao/protocol";

/** Messages carry no id: a ref is role plus timestamp, the same pair `MessageRef` uses. */
export function refKey(ref: FreehandMessageRef): string {
	return `${ref.role}:${ref.timestamp}`;
}

const trimZero = (n: number) => n.toFixed(1).replace(/\.0$/, "");

/** Headline sizes: 850, 51k, 132k, 1.2M. */
export function fmtK(tokens: number): string {
	const n = Math.max(0, tokens);
	if (n < 1000) return String(Math.round(n));
	if (Math.round(n / 1000) < 1000) return `${Math.round(n / 1000)}k`;
	return `${trimZero(n / 1e6)}M`;
}

/** Sizes of single items, always one decimal so a column lines up: 0.1k, 2.6k, 18.0k. */
export function fmtItemK(tokens: number): string {
	return `${(Math.max(0, tokens) / 1000).toFixed(1)}k`;
}

/** Change from `before` to `after` in whole percent, signed: -61. Zero when there was nothing before. */
export function changePercent(before: number, after: number): number {
	if (before <= 0) return 0;
	return Math.round(((after - before) / before) * 100);
}

/** "-61%" or "+4%". */
export function fmtChange(before: number, after: number): string {
	const p = changePercent(before, after);
	return `${p > 0 ? "+" : ""}${p}%`;
}

/** USD with cents: $3.60. */
export function fmtUsd(usd: number): string {
	return `$${usd.toFixed(2)}`;
}

/** Whether a net USD saving has paid back the re-caching it cost: a negative estimate is shown as "not paid back yet". */
export function paidBack(savedUsd: number): boolean {
	return savedUsd >= 0;
}

/** Items a tidy card shows before "N more". */
export const TIDY_ITEMS_SHOWN = 5;

/** A copy sorted by the tokens each item freed, largest first; ties keep their order. */
export function byFreed<T>(items: readonly T[], freed: (item: T) => number): T[] {
	return items
		.map((item, i) => ({ item, i, n: freed(item) }))
		.sort((a, b) => b.n - a.n || a.i - b.i)
		.map((x) => x.item);
}

/** The items to list and how many stay hidden: all when `all`, else the first `TIDY_ITEMS_SHOWN`. */
export function shownItems<T>(items: readonly T[], all: boolean): { shown: T[]; hidden: number } {
	if (all || items.length <= TIDY_ITEMS_SHOWN) return { shown: [...items], hidden: 0 };
	return { shown: items.slice(0, TIDY_ITEMS_SHOWN), hidden: items.length - TIDY_ITEMS_SHOWN };
}

/** Cut to `max` characters with an ellipsis. */
export function clip(text: string, max: number): string {
	const t = text.trim();
	return t.length > max ? `${t.slice(0, Math.max(0, max - 1)).trimEnd()}…` : t;
}

export type ExcerptKind = "bash" | "read" | "write" | "edit" | "search";

const TOOL_KINDS: Readonly<Record<string, ExcerptKind>> = {
	bash: "bash",
	shell: "bash",
	read: "read",
	write: "write",
	edit: "edit",
	grep: "search",
	find: "search",
	ls: "search",
};

/** A removed tool result's excerpt is "tool: target"; a known tool with a target gives the kind to label it by. */
export function parseToolExcerpt(excerpt: string): { kind: ExcerptKind; target: string } | null {
	const at = excerpt.indexOf(": ");
	if (at <= 0) return null;
	const kind = TOOL_KINDS[excerpt.slice(0, at)];
	const target = excerpt.slice(at + 2).trim();
	return kind && target ? { kind, target } : null;
}

/** Simple Markdown as plain text for one-line display: code ticks, emphasis, headings, list markers and links go. */
export function stripMarkdown(text: string): string {
	return text
		.replace(/```[^\n]*\n?/g, "")
		.replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
		.replace(/^\s{0,3}#{1,6}\s+/gm, "")
		.replace(/^\s*(?:[-*+]|\d+[.)])\s+/gm, "")
		.replace(/^\s*>\s?/gm, "")
		.replace(/`([^`]*)`/g, "$1")
		.replace(/(\*\*|__)(.+?)\1/g, "$2")
		.replace(/(^|[^\w*])([*_])(?=\S)(.+?)(?<=\S)\2(?![\w*])/g, "$1$3")
		.replace(/~~(.+?)~~/g, "$1")
		.replace(/\s+/g, " ")
		.trim();
}

/** The popover section exists for PI chats whose agent offers FreeHand. */
export function freehandOffered(runtime: RuntimeKind | undefined, modes: readonly ContextMode[] | undefined): boolean {
	return (runtime ?? "pi") === "pi" && Boolean(modes?.includes("freehand"));
}

export interface FreehandMarks {
	/** Keys of messages the model took out of its context. */
	removed: ReadonlySet<string>;
	/** Keys of messages the model rewrote, with the text it sees now (latest rewrite wins). */
	rewritten: ReadonlyMap<string, string>;
	/** Tidies by the key of their anchor message. */
	anchors: ReadonlyMap<string, readonly FreehandTidy[]>;
}

export const NO_MARKS: FreehandMarks = { removed: new Set(), rewritten: new Map(), anchors: new Map() };

/** A ref without a real timestamp (missing or 0) would match any message that lacks one: it never gets a mark. */
const hasTime = (ref: FreehandMessageRef): boolean => typeof ref.timestamp === "number" && ref.timestamp > 0;

/** Lookup of every message a tidy touched; a message removed after being rewritten counts as removed only. */
export function buildMarks(tidies: readonly FreehandTidy[]): FreehandMarks {
	if (tidies.length === 0) return NO_MARKS;
	const removed = new Set<string>();
	const rewritten = new Map<string, string>();
	const anchors = new Map<string, FreehandTidy[]>();
	const ordered = [...tidies].sort((a, b) => a.at - b.at);
	for (const tidy of ordered) {
		for (const r of tidy.rewritten) if (hasTime(r.ref)) rewritten.set(refKey(r.ref), r.after);
		for (const r of tidy.removed) if (hasTime(r.ref)) removed.add(refKey(r.ref));
		if (!hasTime(tidy.anchor)) continue;
		const key = refKey(tidy.anchor);
		anchors.set(key, [...(anchors.get(key) ?? []), tidy]);
	}
	for (const key of removed) rewritten.delete(key);
	return { removed, rewritten, anchors };
}

/** Which message each content block belongs to, so a block in a merged turn still finds its marks. */
export function blockOwners(messages: readonly ChatMessage[]): WeakMap<object, string> {
	const owners = new WeakMap<object, string>();
	for (const m of messages) {
		if (m.role !== "assistant") continue;
		const key = refKey(m);
		for (const block of m.content) if (block) owners.set(block, key);
	}
	return owners;
}

/**
 * Index of the message that renders the tidies anchored at each message: an assistant turn (all its model rounds and
 * tool results) renders them as a whole, so an anchor inside it maps to the turn's first assistant message; any other
 * message renders its own. `quiet` tells which roles sit inside a turn without breaking it (tool results and the like).
 */
export function placeTidies(messages: readonly ChatMessage[], anchors: FreehandMarks["anchors"], quiet: (role: string | undefined) => boolean): Map<number, FreehandTidy[]> {
	const placed = new Map<number, FreehandTidy[]>();
	if (anchors.size === 0) return placed;
	messages.forEach((m, k) => {
		const tidies = anchors.get(refKey(m));
		if (!tidies) return;
		const owner = ownerIndex(messages, k, quiet);
		placed.set(owner, [...(placed.get(owner) ?? []), ...tidies]);
	});
	return placed;
}

function ownerIndex(messages: readonly ChatMessage[], k: number, quiet: (role: string | undefined) => boolean): number {
	const inTurn = (i: number) => {
		const role = messages[i]?.role;
		return role === "assistant" || quiet(role);
	};
	if (!inTurn(k)) return k;
	let j = k;
	while (j > 0 && inTurn(j - 1)) j--;
	// Quiet messages ahead of the first assistant one belong to no turn: they stay with the anchor itself.
	while (j < k && messages[j]?.role !== "assistant") j++;
	return messages[j]?.role === "assistant" ? j : k;
}

/** A report with one more tidy (replacing one with the same id). */
export function withTidy(report: FreehandReport, tidy: FreehandTidy): FreehandReport {
	return { ...report, tidies: [...report.tidies.filter((t) => t.id !== tidy.id), tidy] };
}

/** The per-session report map after a fetch; `null` (no FreeHand data) drops the entry. */
export function storeReport(all: Readonly<Record<string, FreehandReport>>, sessionId: string, report: FreehandReport | null): Record<string, FreehandReport> {
	if (report) return { ...all, [sessionId]: report };
	if (!(sessionId in all)) return { ...all };
	const { [sessionId]: _dropped, ...rest } = all;
	return rest;
}

export interface SparkPoint {
	x: number;
	y: number;
	turn: number;
	tidied: boolean;
}

export interface Sparkline {
	points: SparkPoint[];
	/** Path of the line through every point. */
	line: string;
	/** The line closed down to the baseline, for the shaded area. */
	area: string;
	baseline: number;
}

export interface SparkBox {
	width: number;
	height: number;
	/** Room kept above the highest point and below the baseline (for the tidy labels). */
	top: number;
	bottom: number;
	/** Horizontal room at each end, so end dots are not cut off. */
	side: number;
}

const r1 = (n: number) => Math.round(n * 10) / 10;

/** Context size over model calls, scaled to the box: the largest call reaches the top, zero sits on the baseline. */
export function sparkline(series: readonly FreehandPoint[], box: SparkBox): Sparkline {
	const baseline = box.height - box.bottom;
	if (series.length === 0) return { points: [], line: "", area: "", baseline };
	const max = Math.max(1, ...series.map((p) => p.tokens));
	const span = box.width - box.side * 2;
	const step = series.length > 1 ? span / (series.length - 1) : 0;
	const points = series.map((p, i) => ({
		x: r1(series.length > 1 ? box.side + i * step : box.width / 2),
		y: r1(baseline - (Math.max(0, p.tokens) / max) * (baseline - box.top)),
		turn: p.turn,
		tidied: p.tidied,
	}));
	const line = points.map((p, i) => `${i === 0 ? "M" : "L"}${p.x} ${p.y}`).join(" ");
	const first = points[0];
	const last = points[points.length - 1];
	const area = first && last ? `${line} L${last.x} ${baseline} L${first.x} ${baseline} Z` : "";
	return { points, line, area, baseline };
}
