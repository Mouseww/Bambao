// FreeHand context mode: the report the context popover shows (FreehandReport), built from the session entries of the
// current branch. Pure; the PI session supplies the entries, the model prices and the live totals.
//
// Savings are a net estimate. Every later model call no longer carries a tidy's freed tokens; with prompt caching those
// would mostly have been cache reads, so they are priced at the call's cache-read price. A tidy also forces the first
// call after it to write everything from the earliest edited message onward to the cache again; that costs the
// difference between the cache-write and cache-read price for those tokens, and is subtracted.
import type { FreehandPoint, FreehandReport, FreehandTidy } from "@bambao/protocol";
import { CONTEXT_MODE_ENTRY } from "./capabilities.ts";
import { type FreehandStats, statusLine } from "./freehand.ts";
import { FREEHAND_TIDY_ENTRY } from "./freehand-tidy.ts";

/** The parts of a PI session entry the report reads (structural subset of PI's SessionEntry). */
export interface ReportEntry {
	type: string;
	customType?: string;
	data?: unknown;
	message?: unknown;
}

export interface ReportInput {
	/** Entries of the current branch, oldest first. */
	entries: readonly ReportEntry[];
	contextWindow: number;
	/** The current model's prices in USD per million tokens; absent or zero when unknown. */
	inputUsdPerMillion?: number;
	cacheReadUsdPerMillion?: number;
	cacheWriteUsdPerMillion?: number;
	/** Live totals for the status line the model sees. */
	stats: FreehandStats;
}

/** The current model's prices in USD per token; 0 when unknown. */
export interface ModelPrices {
	input: number;
	cacheRead: number;
	cacheWrite: number;
}

interface Walk {
	tidies: FreehandTidy[];
	series: FreehandPoint[];
	/** Tokens freed by each tidy that no compaction has removed yet; every later model call saves them. */
	live: number[];
	/** Tokens re-cached by tidies whose first later call has not come yet. */
	pendingRebuild: number;
	savedTokens: number;
	savedUsd: number;
	/** Whether any counted call had a price. */
	priced: boolean;
	prices: ModelPrices;
	pendingTidy: boolean;
	ranFreehand: boolean;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const perToken = (usdPerMillion: number | undefined): number => Math.max(0, usdPerMillion ?? 0) / 1_000_000;

/** Whether a stored value has the shape of a FreehandTidy (entries are read from disk without validation). */
export function isFreehandTidy(v: unknown): v is FreehandTidy {
	return (
		isRecord(v) &&
		typeof v.id === "string" &&
		isRecord(v.anchor) &&
		Array.isArray(v.removed) &&
		Array.isArray(v.rewritten) &&
		typeof v.contextBefore === "number" &&
		typeof v.contextAfter === "number"
	);
}

/** Context size a reply was sent with: all input tokens, cached or not; 0 when the reply reported no usage. */
function callTokens(message: unknown): number {
	if (!isRecord(message) || message.role !== "assistant" || !isRecord(message.usage)) return 0;
	const u = message.usage;
	return num(u.input) + num(u.cacheRead) + num(u.cacheWrite);
}

type UsageKind = "input" | "cacheRead" | "cacheWrite";

/** What this reply paid per token of one kind (USD), from its own usage; 0 when it reported no such cost. */
function callPerToken(message: unknown, kind: UsageKind): number {
	if (!isRecord(message) || !isRecord(message.usage) || !isRecord(message.usage.cost)) return 0;
	const tokens = num(message.usage[kind]);
	const cost = num(message.usage.cost[kind]);
	return tokens > 0 && cost > 0 ? cost / tokens : 0;
}

/** Price of a token the call no longer carries: its cache-read price, else the model's, else the input price. */
export function readPerToken(message: unknown, prices: ModelPrices): number {
	return callPerToken(message, "cacheRead") || prices.cacheRead || callPerToken(message, "input") || prices.input;
}

/** Extra price of re-caching a token instead of reading it from the cache; 0 when no cache-write price is known. */
export function rebuildPerToken(message: unknown, prices: ModelPrices): number {
	const write = callPerToken(message, "cacheWrite") || prices.cacheWrite;
	return write > 0 ? Math.max(0, write - readPerToken(message, prices)) : 0;
}

/** Adds the savings of one counted model call: each live tidy's freed tokens, less the re-caching of new tidies. */
function saveOnCall(walk: Walk, message: unknown): Walk {
	const freed = walk.live.reduce((n, t) => n + t, 0);
	if (freed <= 0 && walk.pendingRebuild <= 0) return walk;
	const read = readPerToken(message, walk.prices);
	const rebuild = walk.pendingRebuild > 0 ? walk.pendingRebuild * rebuildPerToken(message, walk.prices) : 0;
	return {
		...walk,
		pendingRebuild: 0,
		savedTokens: walk.savedTokens + freed,
		savedUsd: walk.savedUsd + freed * read - rebuild,
		priced: walk.priced || read > 0,
	};
}

function addTidy(walk: Walk, tidy: FreehandTidy): Walk {
	// A tidy that listed nothing (its edits hit no message that can be shown) is not worth a row.
	if (!tidy.removed.length && !tidy.rewritten.length) return walk;
	const freed = Math.max(0, tidy.contextBefore - tidy.contextAfter);
	const rebuild = Math.max(0, num(tidy.rebuildTokens));
	return { ...walk, tidies: [...walk.tidies, tidy], live: [...walk.live, freed], pendingRebuild: walk.pendingRebuild + rebuild, pendingTidy: true };
}

function step(walk: Walk, entry: ReportEntry): Walk {
	// A compaction rewrites the context: tidies before it no longer save anything, and the cache is rebuilt anyway.
	if (entry.type === "compaction") return { ...walk, live: [], pendingRebuild: 0 };
	if (entry.type === "custom" && entry.customType === CONTEXT_MODE_ENTRY) {
		const freehand = isRecord(entry.data) && entry.data.mode === "freehand";
		return freehand ? { ...walk, ranFreehand: true } : walk;
	}
	if (entry.type === "custom" && entry.customType === FREEHAND_TIDY_ENTRY && isFreehandTidy(entry.data)) return addTidy(walk, entry.data);
	const tokens = entry.type === "message" ? callTokens(entry.message) : 0;
	if (tokens <= 0) return walk;
	const point: FreehandPoint = { turn: walk.series.length + 1, tokens, tidied: walk.pendingTidy };
	return saveOnCall({ ...walk, series: [...walk.series, point], pendingTidy: false }, entry.message);
}

/** The FreeHand report for one branch, or null when the chat never ran in FreeHand. */
export function buildFreehandReport(input: ReportInput): FreehandReport | null {
	const prices: ModelPrices = {
		input: perToken(input.inputUsdPerMillion),
		cacheRead: perToken(input.cacheReadUsdPerMillion),
		cacheWrite: perToken(input.cacheWriteUsdPerMillion),
	};
	const start: Walk = { tidies: [], series: [], live: [], pendingRebuild: 0, savedTokens: 0, savedUsd: 0, priced: false, prices, pendingTidy: false, ranFreehand: false };
	const walk = input.entries.reduce(step, start);
	if (!walk.ranFreehand && !walk.tidies.length) return null;
	return {
		tidies: walk.tidies,
		series: walk.series,
		savedTokens: walk.savedTokens,
		...(walk.priced ? { savedUsd: walk.savedUsd } : {}),
		statusLine: statusLine(input.stats),
		contextWindow: input.contextWindow,
	};
}
