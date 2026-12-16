// FreeHand context mode: when to remind the model to tidy, and what to tell it. Pure; the controller decides at the end
// of each step that ran tools and stores the highest size level already nudged as a custom entry, so a restart does not
// repeat a reminder.
import { blocksFromProjection, type ProjectedEntryLike } from "./freehand.ts";
import { callArgsOf, excerptOf } from "./freehand-tidy.ts";
import { estimateTranscript } from "./tokens.ts";

/** Custom entry that stores the highest prunable-size level already nudged ({ level }). */
export const FREEHAND_NUDGE_ENTRY = "bambao.freehandNudge";
/** Prunable size steps that each earn one reminder (100k, 200k, ...). */
export const NUDGE_LEVEL_TOKENS = 100_000;
/** A step whose tool results together exceed this earns one reminder. */
export const BULKY_STEP_TOKENS = 20_000;
/** Blocks in the last part of the context (by tokens) count as recent: editing them re-caches little. */
const RECENT_SHARE = 0.2;
const LISTED_BLOCKS = 5;

/** One editable block of the exported context, sized. */
export interface PrunableBlock {
	/** The block id in context.md (the session entry id). */
	id: string;
	/** "tool: target" for a tool result, else the start of the text. */
	label: string;
	tokens: number;
	/** Within the last ~20% of the context. */
	recent: boolean;
}

export interface NudgeInput {
	blocks: readonly PrunableBlock[];
	/** Highest level already nudged (or set by a tidy). */
	lastLevel: number;
	/** Estimated tokens of the step's tool results. */
	stepToolTokens: number;
}

export interface NudgeDecision {
	/** Level to remember from now on. */
	level: number;
	/** The reminder for the model, or null when none is due. */
	text: string | null;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function compact(n: number): string {
	return n >= 1_000 ? `${Math.round(n / 1_000)}k` : String(Math.round(n));
}

/** The size level of a prunable total: 0 below 100k, 1 from 100k, 2 from 200k, ... */
export function nudgeLevel(prunableTokens: number): number {
	return Math.max(0, Math.floor(prunableTokens / NUDGE_LEVEL_TOKENS));
}

/** Every editable block of the context with its estimated size and whether it is recent, oldest first. */
export function prunableBlocks(entries: readonly ProjectedEntryLike[]): PrunableBlock[] {
	const editable = new Set(blocksFromProjection(entries).filter((b) => b.editable).map((b) => b.id));
	const sizes = entries.map((e) => estimateTranscript(e.messages));
	const total = sizes.reduce((n, t) => n + t, 0);
	const recentFrom = total * (1 - RECENT_SHARE);
	const calls = callArgsOf(entries);
	let offset = 0;
	return entries.flatMap((entry, i) => {
		offset += sizes[i] ?? 0;
		const id = entry.sourceEntry.id;
		const message = entry.messages.filter(isRecord).find((m) => m.role !== "system");
		if (!editable.has(id) || !message) return [];
		// A block reaching into the last part counts as recent, so one large final block does too.
		return [{ id, label: excerptOf(message, calls), tokens: sizes[i] ?? 0, recent: offset > recentFrom }];
	});
}

const normPath = (p: string): string => p.replace(/\\/g, "/").toLowerCase();

/** Ids of the step's tool calls that ran on the context file (reading it to tidy is not bulky work). */
function contextFileCalls(message: unknown, file: string): ReadonlySet<string> {
	const target = normPath(file);
	const content = isRecord(message) && Array.isArray(message.content) ? message.content : [];
	const touches = (args: unknown): boolean => isRecord(args) && Object.values(args).some((v) => typeof v === "string" && normPath(v).includes(target));
	return new Set(content.flatMap((p) => (isRecord(p) && p.type === "toolCall" && typeof p.id === "string" && touches(p.arguments) ? [p.id] : [])));
}

/** Estimated tokens of a step's tool results, leaving out those that ran on the context file itself. */
export function stepToolTokens(message: unknown, toolResults: readonly unknown[], file: string): number {
	const skip = contextFileCalls(message, file);
	const counted = toolResults.filter((r) => !(isRecord(r) && typeof r.toolCallId === "string" && skip.has(r.toolCallId)));
	return estimateTranscript(counted);
}

/** A context edit as the controller applies it: the target block and its new content, or null to drop it. */
export interface NudgeEdit {
	targetId: string;
	replacement: { content: unknown } | null;
}

/** Estimated prunable size once the edits apply: edited blocks count at their new size, dropped ones not at all. */
export function prunableAfter(blocks: readonly PrunableBlock[], edits: readonly NudgeEdit[]): number {
	const byId = new Map(edits.map((e) => [e.targetId, e.replacement] as const));
	return blocks.reduce((n, b) => {
		if (!byId.has(b.id)) return n + b.tokens;
		const next = byId.get(b.id);
		return next ? n + estimateTranscript([{ role: "user", content: next.content }]) : n;
	}, 0);
}

/** The reminder text: total prunable size and the largest blocks by id. */
export function nudgeText(blocks: readonly PrunableBlock[]): string {
	const total = blocks.reduce((n, b) => n + b.tokens, 0);
	const largest = [...blocks].sort((a, b) => b.tokens - a.tokens).slice(0, LISTED_BLOCKS);
	const listed = largest.map((b) => `${b.id} ${b.label || "(no text)"} ${compact(b.tokens)} (${b.recent ? "recent" : "older"})`);
	return `Tidy now: prunable context ${compact(total)}. Largest: ${listed.join(", ")}. Prefer recent ones.`;
}

/** Whether to remind the model after a step: a new 100k level of prunable size, or a step with bulky tool output. */
export function decideNudge(input: NudgeInput): NudgeDecision {
	const total = input.blocks.reduce((n, b) => n + b.tokens, 0);
	const level = nudgeLevel(total);
	const due = level > input.lastLevel || input.stepToolTokens > BULKY_STEP_TOKENS;
	return { level: Math.max(level, input.lastLevel), text: due && input.blocks.length ? nudgeText(input.blocks) : null };
}

/** The level stored by the newest nudge entry of a branch; 0 when there is none. */
export function lastNudgeLevel(entries: readonly unknown[]): number {
	for (let i = entries.length - 1; i >= 0; i--) {
		const e = entries[i];
		if (!isRecord(e) || e.type !== "custom" || e.customType !== FREEHAND_NUDGE_ENTRY || !isRecord(e.data)) continue;
		const level = e.data.level;
		if (typeof level === "number" && Number.isFinite(level)) return Math.max(0, Math.floor(level));
	}
	return 0;
}
