// FreeHand context mode: the report the context popover shows (FreehandReport), built from the session entries of the
// current branch. Pure; the PI session supplies the entries, the model price and the live totals.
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
	/** The current model's input price in USD per million tokens; absent or zero when unknown. */
	inputUsdPerMillion?: number;
	/** Live totals for the status line the model sees. */
	stats: FreehandStats;
}

interface Walk {
	tidies: FreehandTidy[];
	series: FreehandPoint[];
	/** Tokens freed by each tidy that no compaction has removed yet; every later model call saves them. */
	live: number[];
	savedTokens: number;
	savedUsd: number;
	/** Whether any counted call had a price. */
	priced: boolean;
	/** The current model's input price in USD per token, for calls whose own price is unknown; 0 when unknown. */
	fallbackPerToken: number;
	pendingTidy: boolean;
	ranFreehand: boolean;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);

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

/** What this reply paid per input token (USD), from its own usage; 0 when it reported no input cost. */
function callPerToken(message: unknown): number {
	if (!isRecord(message) || !isRecord(message.usage) || !isRecord(message.usage.cost)) return 0;
	const input = num(message.usage.input);
	const cost = num(message.usage.cost.input);
	return input > 0 && cost > 0 ? cost / input : 0;
}

/** Adds the savings of one counted model call: each live tidy's freed tokens, at the call's own price. */
function saveOnCall(walk: Walk, message: unknown): Walk {
	const freed = walk.live.reduce((n, t) => n + t, 0);
	if (freed <= 0) return walk;
	const perToken = callPerToken(message) || walk.fallbackPerToken;
	return {
		...walk,
		savedTokens: walk.savedTokens + freed,
		savedUsd: walk.savedUsd + freed * perToken,
		priced: walk.priced || perToken > 0,
	};
}

function step(walk: Walk, entry: ReportEntry): Walk {
	// A compaction rewrites the context: tidies before it no longer save anything.
	if (entry.type === "compaction") return { ...walk, live: [] };
	if (entry.type === "custom" && entry.customType === CONTEXT_MODE_ENTRY) {
		const freehand = isRecord(entry.data) && entry.data.mode === "freehand";
		return freehand ? { ...walk, ranFreehand: true } : walk;
	}
	if (entry.type === "custom" && entry.customType === FREEHAND_TIDY_ENTRY && isFreehandTidy(entry.data)) {
		const tidy = entry.data;
		// A tidy that listed nothing (its edits hit no message that can be shown) is not worth a row.
		if (!tidy.removed.length && !tidy.rewritten.length) return walk;
		const freed = Math.max(0, tidy.contextBefore - tidy.contextAfter);
		return { ...walk, tidies: [...walk.tidies, tidy], live: [...walk.live, freed], pendingTidy: true };
	}
	const tokens = entry.type === "message" ? callTokens(entry.message) : 0;
	if (tokens <= 0) return walk;
	const point: FreehandPoint = { turn: walk.series.length + 1, tokens, tidied: walk.pendingTidy };
	return saveOnCall({ ...walk, series: [...walk.series, point], pendingTidy: false }, entry.message);
}

/** The FreeHand report for one branch, or null when the chat never ran in FreeHand. */
export function buildFreehandReport(input: ReportInput): FreehandReport | null {
	const fallbackPerToken = Math.max(0, input.inputUsdPerMillion ?? 0) / 1_000_000;
	const start: Walk = { tidies: [], series: [], live: [], savedTokens: 0, savedUsd: 0, priced: false, fallbackPerToken, pendingTidy: false, ranFreehand: false };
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
