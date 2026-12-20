// FreeHand context mode: sizing and labelling the blocks the model may edit, and measuring a step's tool output. Pure;
// freehand-schedule.ts decides when to ask for a tidy and uses these helpers for the numbers and the block list.
import { blocksFromProjection, type ProjectedEntryLike } from "./freehand.ts";
import { callArgsOf, excerptOf } from "./freehand-tidy.ts";
import { estimateTranscript } from "./tokens.ts";

/** Legacy custom entry that stored the highest prunable-size level already nudged ({ level }); still read. */
export const FREEHAND_NUDGE_ENTRY = "bambao.freehandNudge";
/** Blocks in the last part of the context (by tokens) count as recent: editing them re-caches little. */
const RECENT_SHARE = 0.2;

/** One editable block of the exported context, sized. */
export interface PrunableBlock {
	/** The block id in context.md (the session entry id). */
	id: string;
	/** "tool: target" for a tool result, else the start of the text. */
	label: string;
	tokens: number;
	/** Within the last ~20% of the context. */
	recent: boolean;
	toolResult?: boolean;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Tokens in short form: 48k, 500. */
export function compactTokens(n: number): string {
	return n >= 1_000 ? `${Math.round(n / 1_000)}k` : String(Math.round(n));
}

/**
 * Every editable block of the context with its estimated size and whether it is recent, oldest first. Entries in
 * `readonlyIds` (the protected recent steps) are left out, as the model cannot edit them.
 */
export function prunableBlocks(entries: readonly ProjectedEntryLike[], readonlyIds: ReadonlySet<string> = new Set()): PrunableBlock[] {
	const editable = new Set(blocksFromProjection(entries, readonlyIds).filter((b) => b.editable).map((b) => b.id));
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
		return [{ id, toolResult: message.role === "toolResult", label: excerptOf(message, calls), tokens: sizes[i] ?? 0, recent: offset > recentFrom }];
	});
}

/** Total estimated tokens of the blocks. */
export function prunableTotal(blocks: readonly PrunableBlock[]): number {
	return blocks.reduce((n, b) => n + b.tokens, 0);
}

const normPath = (p: string): string => p.replace(/\\/g, "/").toLowerCase();

/** Ids of the step's tool calls that ran on the context file (reading it to tidy is not bulky work). */
export function contextFileCalls(message: unknown, file: string): ReadonlySet<string> {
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

/** Total editable size and every editable block, largest first, by id, label, size and position. */
export function nudgeText(blocks: readonly PrunableBlock[]): string {
	const sorted = [...blocks].sort((a, b) => b.tokens - a.tokens);
	const listed = sorted.map((b) => `${b.id} ${b.label || "(no text)"} ${compactTokens(b.tokens)} (${b.recent ? "recent" : "older"})`);
	return `Editable context ${compactTokens(prunableTotal(blocks))}. Blocks by size: ${listed.join(", ")}.`;
}
