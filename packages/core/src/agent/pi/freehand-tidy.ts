// FreeHand context mode: what one applied edit did, in the shape the UI shows (FreehandTidy). Pure; the controller
// builds one at the turn boundary that applies the edits and PI stores it as a custom entry next to them.
import type { FreehandMessageRef, FreehandRemoved, FreehandRewritten, FreehandTidy } from "@bambao/protocol";
import { type ContextReplacement, type ProjectedEntryLike, REMOVED_RESULT_TEXT, textOf } from "./freehand.ts";
import { estimateTranscript } from "./tokens.ts";

/** Custom entry that stores one tidy in the transcript, so it can be shown again after a reload. */
export const FREEHAND_TIDY_ENTRY = "bambao.freehandTidy";

const EXCERPT_CHARS = 60;
const BEFORE_CHARS = 200;

export interface AppliedEdit {
	targetId: string;
	replacement: ContextReplacement;
}

export interface TidyInput {
	id: string;
	at: number;
	/** The model context the edits were measured against. */
	entries: readonly ProjectedEntryLike[];
	edits: readonly AppliedEdit[];
	/** The last message of the step that made the edit. */
	anchor: unknown;
	/** Context size before the edit as the session reports it; null estimates it from `entries`. */
	contextTokens: number | null;
}

type Message = Record<string, unknown>;

interface Change {
	removed?: FreehandRemoved;
	rewritten?: FreehandRewritten;
	freed: number;
}

const isRecord = (v: unknown): v is Message => typeof v === "object" && v !== null && !Array.isArray(v);
const tokensOf = (message: Message): number => estimateTranscript([message]);

export function refOf(message: unknown): FreehandMessageRef {
	const m = isRecord(message) ? message : {};
	return { role: typeof m.role === "string" ? m.role : "unknown", timestamp: typeof m.timestamp === "number" ? m.timestamp : 0 };
}

function clip(text: string, max: number): string {
	return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();

function toolCallNames(content: unknown): string[] {
	return Array.isArray(content) ? content.flatMap((p) => (isRecord(p) && p.type === "toolCall" ? [String(p.name ?? "tool")] : [])) : [];
}

/** Arguments of every tool call in the context, by call id, so a result can be named by what it was run on. */
export type CallArgs = ReadonlyMap<string, Message>;

export function callArgsOf(entries: readonly ProjectedEntryLike[]): CallArgs {
	const calls = new Map<string, Message>();
	for (const entry of entries) {
		for (const m of entry.messages) {
			if (!isRecord(m) || !Array.isArray(m.content)) continue;
			for (const p of m.content) if (isRecord(p) && p.type === "toolCall" && typeof p.id === "string" && isRecord(p.arguments)) calls.set(p.id, p.arguments);
		}
	}
	return calls;
}

const PATH_KEYS = ["path", "file_path", "filePath", "file", "target"];
const SHELL_TOOLS = new Set(["bash", "shell"]);

const basename = (p: string): string => p.replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? p;

/** What a tool call ran on: a shell command's first line, a file's name, otherwise a pattern; "" when none is found. */
function targetOf(tool: string, args: Message | undefined): string {
	if (!args) return "";
	const str = (key: string): string => (typeof args[key] === "string" ? (args[key] as string) : "");
	if (SHELL_TOOLS.has(tool)) {
		const command = (str("command") || str("cmd")).split("\n").map((l) => l.trim()).find(Boolean) ?? "";
		return clip(oneLine(command), EXCERPT_CHARS);
	}
	const path = PATH_KEYS.map(str).find(Boolean);
	if (path) return clip(basename(path), EXCERPT_CHARS);
	return clip(oneLine(str("pattern") || str("query")), EXCERPT_CHARS);
}

/**
 * One line naming the message: a tool result as "tool: target" (the target comes from its call, else the first line of
 * the result), anything else by the start of its text.
 */
export function excerptOf(message: Message, callArgs: CallArgs = new Map()): string {
	const text = textOf(message.content);
	if (message.role === "toolResult") {
		const tool = typeof message.toolName === "string" ? message.toolName : "tool";
		const callId = typeof message.toolCallId === "string" ? message.toolCallId : "";
		const first = targetOf(tool, callArgs.get(callId)) || (text.split("\n").map((l) => l.trim()).find(Boolean) ?? "");
		return clip(oneLine(first ? `${tool}: ${first}` : tool), EXCERPT_CHARS);
	}
	const line = oneLine(text);
	if (line) return clip(line, EXCERPT_CHARS);
	const calls = toolCallNames(message.content);
	return calls.length ? clip(`tool calls: ${calls.join(", ")}`, EXCERPT_CHARS) : "";
}

function changeOf(message: Message, replacement: ContextReplacement, calls: CallArgs): Change {
	// Messages are identified by role and timestamp: one without a timestamp cannot be shown, so it is left out.
	if (typeof message.timestamp !== "number") return { freed: 0 };
	const before = tokensOf(message);
	const removed = (tokens: number, freed: number): Change => ({ removed: { ref: refOf(message), excerpt: excerptOf(message, calls), tokens }, freed });
	if (replacement === null) return removed(before, before);
	const after = tokensOf({ ...message, content: replacement.content });
	const nextText = textOf(replacement.content);
	// A dropped tool result whose call stays keeps a placeholder text: for the user it is still a removal.
	if (message.role === "toolResult" && nextText === REMOVED_RESULT_TEXT) return removed(before, before - after);
	const original = textOf(message.content).trim();
	return {
		rewritten: { ref: refOf(message), before: clip(original, BEFORE_CHARS), after: nextText, tokensBefore: before, tokensAfter: after },
		freed: before - after,
	};
}

/**
 * Tokens the first call after the edit writes to the prompt cache again: everything from the earliest edited entry to
 * the end of the context, as it is after the edit.
 */
function rebuildTokensOf(entries: readonly ProjectedEntryLike[], edits: readonly AppliedEdit[], freed: number): number {
	const edited = new Set(edits.map((e) => e.targetId));
	const first = entries.findIndex((e) => edited.has(e.sourceEntry.id));
	if (first < 0) return 0;
	const tail = estimateTranscript(entries.slice(first).flatMap((e) => e.messages));
	return Math.max(0, Math.round(tail - freed));
}

function messageOf(entries: readonly ProjectedEntryLike[], id: string): Message | undefined {
	const entry = entries.find((e) => e.sourceEntry.id === id);
	return entry?.messages.filter(isRecord).find((m) => m.role !== "system");
}

/**
 * The tidy for edits applied together. It may list nothing when no edit touched a message that can be shown; it is still
 * recorded so the chat display knows these edits are FreeHand's, and the report leaves such a tidy out.
 */
export function buildTidy(input: TidyInput): FreehandTidy {
	const calls = callArgsOf(input.entries);
	const changes = input.edits.flatMap((edit) => {
		const message = messageOf(input.entries, edit.targetId);
		return message ? [changeOf(message, edit.replacement, calls)] : [];
	});
	const removed = changes.flatMap((c) => (c.removed ? [c.removed] : []));
	const rewritten = changes.flatMap((c) => (c.rewritten ? [c.rewritten] : []));
	const contextBefore = Math.round(input.contextTokens ?? estimateTranscript(input.entries.flatMap((e) => e.messages)));
	const freed = changes.reduce((n, c) => n + c.freed, 0);
	return {
		id: input.id,
		anchor: refOf(input.anchor),
		at: input.at,
		removed,
		rewritten,
		contextBefore,
		contextAfter: Math.max(0, Math.round(contextBefore - freed)),
		rebuildTokens: rebuildTokensOf(input.entries, input.edits, freed),
	};
}
