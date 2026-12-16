// FreeHand context mode: Bambao decides WHEN the model tidies, the model decides WHAT. Pure; the controller reads the
// schedule state from the chat's branch (so it survives restarts), asks for a tidy pass at the start of a run when one is
// due, and holds every edit to the limits here.
import type { ContextReplacement, ProjectedEntryLike } from "./freehand.ts";
import { contextFileCalls, FREEHAND_NUDGE_ENTRY, nudgeText, type PrunableBlock, stepToolTokens } from "./freehand-nudge.ts";
import { FREEHAND_TIDY_ENTRY } from "./freehand-tidy.ts";
import { estimateTranscript } from "./tokens.ts";

/** The prompt cache counts as cold this long after the last model reply. */
export const TIDY_COLD_MS = 5 * 60_000;
/** A cold cache earns a tidy only once the editable context grew this much since the last tidy. */
export const TIDY_MIN_GROWTH = 20_000;
/** Each new step of editable size (100k, 200k, ...) earns a tidy. */
export const TIDY_LEVEL = 100_000;
/** A step whose tool output exceeds this earns a tidy. */
export const TIDY_BULKY_STEP = 20_000;
/** Model calls between tidies; outside a scheduled tidy an edit applies only after this many. */
export const TIDY_COOLDOWN_CALLS = 20;
/** An edit set must free at least this many tokens. */
export const TIDY_MIN_FREED = 2_000;
/** The most recent model steps whose blocks are readonly. */
export const PROTECTED_STEPS = 3;
/** Steps of a run that got a tidy instruction in which its edit is accepted without the cooldown. */
export const TIDY_WINDOW_STEPS = 4;

/** Custom entry stored with each applied tidy: { level, baseline } (editable size right after it). */
export const FREEHAND_SCHEDULE_ENTRY = "bambao.freehandSchedule";
/** Custom message type of the hidden tidy instruction; its details carry { level }. */
export const FREEHAND_TIDY_ASK_TYPE = "bambao.freehandTidyAsk";

export interface TidyLimits {
	coldMs: number;
	minGrowth: number;
	level: number;
	bulkyStep: number;
	cooldownCalls: number;
	minFreed: number;
	protectedSteps: number;
	windowSteps: number;
}

export const DEFAULT_TIDY_LIMITS: TidyLimits = {
	coldMs: TIDY_COLD_MS,
	minGrowth: TIDY_MIN_GROWTH,
	level: TIDY_LEVEL,
	bulkyStep: TIDY_BULKY_STEP,
	cooldownCalls: TIDY_COOLDOWN_CALLS,
	minFreed: TIDY_MIN_FREED,
	protectedSteps: PROTECTED_STEPS,
	windowSteps: TIDY_WINDOW_STEPS,
};

/** What the branch says about tidying so far. */
export interface ScheduleState {
	/** Model calls (assistant messages) since the last applied tidy, or since the start. */
	callsSinceTidy: number;
	/** Model calls since the last tidy instruction, or since the start. */
	callsSinceAsk: number;
	/** When the last model reply was stored (ms), if any. */
	lastAssistantAt: number | undefined;
	/** Highest size level already asked for or reached by a tidy. */
	level: number;
	/** Editable size right after the last tidy; 0 before the first. */
	baseline: number;
	/** Largest tool output of a single step since the last tidy (context file reads left out). */
	bulkiestStep: number;
	/** Steps since the last tidy that ran tools: their tool result entry ids (context file reads left out). */
	steps: readonly StepInfo[];
}

/** One step of the branch: its reply's entry id and the ids of the tool results that count toward its size. */
export interface StepInfo {
	replyId: string;
	resultIds: readonly string[];
}

export type TidyReason = "cold" | "level" | "bulky";

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** The size level of an editable total: 0 below 100k, 1 from 100k, 2 from 200k, ... */
export function tidyLevel(tokens: number, level: number = TIDY_LEVEL): number {
	return Math.max(0, Math.floor(tokens / level));
}

function timeOf(entry: Record<string, unknown>, message: Record<string, unknown>): number | undefined {
	const at = typeof entry.timestamp === "string" ? Date.parse(entry.timestamp) : Number.NaN;
	if (Number.isFinite(at)) return at;
	return finite(message.timestamp) ? message.timestamp : undefined;
}

/** What a tidy instruction stores in its details, so a declined one is not repeated (also after a restart). */
export interface TidyAskDetails {
	/** Size level asked for. */
	level: number;
	/** Reply id of the newest bulky step reported: it and every step before it no longer count as bulky. */
	bulkyReplyId?: string;
	/** Editable size at a cold-cache ask: the growth needed for the next one counts from here. */
	baseline?: number;
}

interface Step {
	id: string;
	message: unknown;
	results: { id: string; message: Record<string, unknown> }[];
}

const idOf = (entry: Record<string, unknown>): string => (typeof entry.id === "string" ? entry.id : "");
const levelOf = (v: number): number => Math.max(0, Math.floor(v));

/**
 * Folds the branch into the schedule state. It reads a whole transcript on every run start, so it keeps one mutable
 * accumulator private to a single call (linear time) and hands out a fresh state at the end.
 */
class StateReader {
	private calls = { sinceTidy: 0, sinceAsk: 0 };
	private lastAssistantAt: number | undefined;
	private level = 0;
	private baseline = 0;
	private steps: (StepInfo & { tokens: number })[] = [];
	private step: Step | undefined;
	private readonly file: string;

	constructor(file: string) {
		this.file = file;
	}

	close(): void {
		const step = this.step;
		this.step = undefined;
		if (!step?.results.length) return;
		const skip = contextFileCalls(step.message, this.file);
		const counted = step.results.filter((r) => !(typeof r.message.toolCallId === "string" && skip.has(r.message.toolCallId)));
		const tokens = stepToolTokens(step.message, step.results.map((r) => r.message), this.file);
		this.steps.push({ replyId: step.id, resultIds: counted.map((r) => r.id).filter(Boolean), tokens });
	}

	/** Forgets the sizes measured so far (after a tidy or a compaction); the call counters stay. */
	private resetSizes(): void {
		this.step = undefined;
		this.steps = [];
	}

	private message(entry: Record<string, unknown>, message: Record<string, unknown>): void {
		if (message.role === "toolResult") {
			this.step?.results.push({ id: idOf(entry), message });
			return;
		}
		this.close();
		if (message.role !== "assistant") return;
		this.calls.sinceTidy += 1;
		this.calls.sinceAsk += 1;
		this.lastAssistantAt = timeOf(entry, message) ?? this.lastAssistantAt;
		this.step = { id: idOf(entry), message, results: [] };
	}

	private custom(type: string, data: unknown): void {
		const d = isRecord(data) ? data : {};
		if (type === FREEHAND_TIDY_ENTRY) {
			this.resetSizes();
			this.calls.sinceTidy = 0;
		} else if (type === FREEHAND_SCHEDULE_ENTRY) {
			if (finite(d.level)) this.level = levelOf(d.level);
			if (finite(d.baseline)) this.baseline = d.baseline;
		} else if (type === FREEHAND_NUDGE_ENTRY && finite(d.level)) {
			this.level = levelOf(d.level);
		}
	}

	private ask(details: unknown): void {
		const d = isRecord(details) ? details : {};
		this.close();
		this.calls.sinceAsk = 0;
		if (finite(d.level)) this.level = Math.max(this.level, levelOf(d.level));
		if (finite(d.baseline)) this.baseline = d.baseline;
		const upTo = typeof d.bulkyReplyId === "string" ? this.steps.findIndex((s) => s.replyId === d.bulkyReplyId) : -1;
		if (upTo >= 0) this.steps = this.steps.slice(upTo + 1);
	}

	/** A compaction replaced the context: sizes, levels and steps start over. */
	private compaction(): void {
		this.resetSizes();
		this.level = 0;
		this.baseline = 0;
	}

	read(entry: unknown): void {
		if (!isRecord(entry)) return;
		if (entry.type === "message" && isRecord(entry.message)) this.message(entry, entry.message);
		else if (entry.type === "custom" && typeof entry.customType === "string") this.custom(entry.customType, entry.data);
		else if (entry.type === "custom_message" && entry.customType === FREEHAND_TIDY_ASK_TYPE) this.ask(entry.details);
		else if (entry.type === "compaction") this.compaction();
	}

	result(): ScheduleState {
		this.close();
		return {
			callsSinceTidy: this.calls.sinceTidy,
			callsSinceAsk: this.calls.sinceAsk,
			lastAssistantAt: this.lastAssistantAt,
			level: this.level,
			baseline: this.baseline,
			bulkiestStep: this.steps.reduce((max, s) => Math.max(max, s.tokens), 0),
			steps: this.steps.map((s) => ({ replyId: s.replyId, resultIds: s.resultIds })),
		};
	}
}

/** The schedule state of a branch (PI session entries, oldest first). */
export function scheduleStateOf(branch: readonly unknown[], file: string): ScheduleState {
	const reader = new StateReader(file);
	for (const entry of branch) reader.read(entry);
	return reader.result();
}

/** Model calls still needed before the cooldown allows a tidy. */
export function cooldownLeft(calls: number, limits: TidyLimits = DEFAULT_TIDY_LIMITS): number {
	return Math.max(0, limits.cooldownCalls - calls);
}

export interface DueInput {
	state: ScheduleState;
	/** Editable tokens now. */
	editable: number;
	now: number;
	limits?: TidyLimits;
}

/** Why a tidy pass is due at the start of a run, or null when none is (or the cooldown holds it back). */
export function isTidyDue(input: DueInput): TidyReason | null {
	const { state, editable, now } = input;
	const limits = input.limits ?? DEFAULT_TIDY_LIMITS;
	if (cooldownLeft(Math.min(state.callsSinceTidy, state.callsSinceAsk), limits) > 0) return null;
	if (tidyLevel(editable, limits.level) > state.level) return "level";
	if (state.bulkiestStep > limits.bulkyStep) return "bulky";
	const cold = state.lastAssistantAt !== undefined && now - state.lastAssistantAt > limits.coldMs;
	return cold && editable - state.baseline >= limits.minGrowth ? "cold" : null;
}

/** Whether an edit set may apply now: inside a scheduled tidy window, or after a full cooldown since the last tidy. */
export function editsAllowed(inWindow: boolean, callsSinceTidy: number, limits: TidyLimits = DEFAULT_TIDY_LIMITS): boolean {
	return inWindow || cooldownLeft(callsSinceTidy, limits) === 0;
}

/** Whether an edit set frees enough to be worth re-caching the context after it. */
export function minFreedOk(freed: number, limits: TidyLimits = DEFAULT_TIDY_LIMITS): boolean {
	return freed >= limits.minFreed;
}

export interface FreedEdit {
	targetId: string;
	replacement: ContextReplacement;
}

/** Estimated tokens the edits free: each edited entry's size before minus after (a dropped one frees all of it). */
export function freedTokens(entries: readonly ProjectedEntryLike[], edits: readonly FreedEdit[]): number {
	const byId = new Map(entries.map((e) => [e.sourceEntry.id, e] as const));
	return edits.reduce((n, edit) => {
		const entry = byId.get(edit.targetId);
		if (!entry) return n;
		const before = estimateTranscript(entry.messages);
		const message = entry.messages.find((m) => isRecord(m) && m.role !== "system");
		const after = edit.replacement && isRecord(message) ? estimateTranscript([{ ...message, content: edit.replacement.content }]) : 0;
		return n + Math.max(0, before - after);
	}, 0);
}

const roleOf = (entry: ProjectedEntryLike): unknown => {
	const message = entry.messages.find((m) => isRecord(m) && m.role !== "system");
	return isRecord(message) ? message.role : undefined;
};

/**
 * Entries the model may not edit: the blocks of the last `steps` model steps (an assistant message and its tool results,
 * to the end of the context) plus the newest user message and the custom messages right after it. 0 steps protects nothing.
 */
export function protectedEntryIds(entries: readonly ProjectedEntryLike[], steps: number = PROTECTED_STEPS): ReadonlySet<string> {
	if (steps <= 0) return new Set();
	const replies = entries.flatMap((e, i) => (roleOf(e) === "assistant" ? [i] : []));
	const from = replies.length ? (replies[Math.max(0, replies.length - steps)] ?? entries.length) : entries.length;
	const recent = entries.slice(from).map((e) => e.sourceEntry.id);
	const lastUser = entries.map(roleOf).lastIndexOf("user");
	if (lastUser < 0) return new Set(recent);
	const tail = entries.slice(lastUser + 1);
	const end = tail.findIndex((e) => roleOf(e) !== "custom");
	const prompt = [entries[lastUser], ...tail.slice(0, end < 0 ? tail.length : end)].flatMap((e) => (e ? [e.sourceEntry.id] : []));
	return new Set([...recent, ...prompt]);
}

const hasText = (entry: ProjectedEntryLike): boolean =>
	entry.messages.some((m) => isRecord(m) && m.role === "assistant" && Array.isArray(m.content) && m.content.some((p) => isRecord(p) && p.type === "text" && typeof p.text === "string" && p.text.trim() !== ""));

/** Index of the last assistant entry with text before `end`, or -1. */
function lastTextReply(entries: readonly ProjectedEntryLike[], end: number): number {
	for (let i = end - 1; i >= 0; i--) {
		const entry = entries[i];
		if (entry && roleOf(entry) === "assistant" && hasText(entry)) return i;
	}
	return -1;
}

/**
 * Entries the model may not edit during a scheduled tidy pass: the newest user message, the custom messages right after
 * it (the tidy instruction), and the previous run's final text reply (what the user is likely answering; its tool
 * results stay editable). With `promptPending` the new user message is not in `entries` yet (the run is about to start),
 * so only the last text reply is protected.
 */
export function tidyPassProtectedIds(entries: readonly ProjectedEntryLike[], promptPending = false): ReadonlySet<string> {
	if (promptPending) {
		const reply = lastTextReply(entries, entries.length);
		return new Set(reply < 0 ? [] : [entries[reply]?.sourceEntry.id ?? ""]);
	}
	const lastUser = entries.map(roleOf).lastIndexOf("user");
	if (lastUser < 0) return new Set();
	const tail = entries.slice(lastUser + 1);
	const end = tail.findIndex((e) => roleOf(e) !== "custom");
	const reply = lastTextReply(entries, lastUser);
	const kept = [...(reply < 0 ? [] : [entries[reply]]), entries[lastUser], ...tail.slice(0, end < 0 ? tail.length : end)];
	return new Set(kept.flatMap((e) => (e ? [e.sourceEntry.id] : [])));
}

/** Largest tool output of one step since the last tidy, counting only results the model can edit now (current size). */
export function editableBulkiest(steps: readonly StepInfo[], blocks: readonly PrunableBlock[]): number {
	const size = stepSizer(blocks);
	return steps.reduce((max, step) => Math.max(max, size(step)), 0);
}

function stepSizer(blocks: readonly PrunableBlock[]): (step: StepInfo) => number {
	const size = new Map(blocks.map((b) => [b.id, b.tokens] as const));
	return (step) => step.resultIds.reduce((n, id) => n + (size.get(id) ?? 0), 0);
}

/** Reply id of the newest step whose editable output exceeds the bulky limit, if any. */
export function lastBulkyReplyId(steps: readonly StepInfo[], blocks: readonly PrunableBlock[], limits: TidyLimits = DEFAULT_TIDY_LIMITS): string | undefined {
	const size = stepSizer(blocks);
	return [...steps].reverse().find((step) => size(step) > limits.bulkyStep)?.replyId;
}

/** What a tidy instruction remembers: the level, the bulky steps it covered and, for a cold cache, the size it saw. */
export function askDetails(reason: TidyReason, level: number, editable: number, bulkyReplyId: string | undefined): TidyAskDetails {
	return { level, ...(bulkyReplyId ? { bulkyReplyId } : {}), ...(reason === "cold" ? { baseline: editable } : {}) };
}

export interface AskInput {
	file: string;
	status: string;
	/** Editable blocks, protected ones left out. */
	blocks: readonly PrunableBlock[];
	limits?: TidyLimits;
}

/** The hidden instruction that starts a scheduled tidy pass. */
export function tidyAskText(input: AskInput): string {
	const limits = input.limits ?? DEFAULT_TIDY_LIMITS;
	return [
		`FreeHand tidy pass, scheduled by Bambao. Status: ${input.status}.`,
		`Before you work on the user's message, tidy your context FIRST: edit ${input.file} once, removing or shortening finished work and bulky tool output you no longer need.`,
		nudgeText(input.blocks),
		`During this pass only the newest user message, this note and your previous final reply are readonly. An edit must free at least about ${Math.round(limits.minFreed / 1_000)}k tokens.`,
		"Then continue with the user's request. If nothing is worth removing, continue with it directly.",
	].join("\n");
}
