// FreeHand context mode, pure part: the model keeps its own context tidy by editing a text file that holds the
// conversation, one block per session entry. This module turns the model context into that file, reads it back, and
// works out which entries changed. No I/O here; freehand-extension.ts does the wiring.
//
// File format (context.md):
//   lines starting with "#" and blank lines outside blocks are comments
//   <<<entry <entryId> <role> [notes...]      block header; notes are informational only
//   ...text...                                 the editable text of that entry
//   >>>entry <entryId>                         block footer, repeats the id
// A text line that itself starts with "<<<entry " or ">>>entry " (after any backslashes) gets one extra leading
// backslash on export, removed again on parse.

/** One session entry as PI projects it into the model context (structural subset of PI's ProjectedSessionEntry). */
export interface ProjectedEntryLike {
	sourceEntry: { id: string; type: string };
	messages: readonly unknown[];
}

/** One block of the exported file. */
export interface ExportBlock {
	id: string;
	role: string;
	text: string;
	/** False for summaries, shell transcripts and anything else the model may read but not change or drop. */
	editable: boolean;
	/** Short informational note shown in the header (kept tool calls, pictures). */
	note: string;
	/** Content parts that are not text and survive an edit (tool calls, thinking, pictures). */
	kept: readonly unknown[];
	/** Assistant: ids of the tool calls it made. */
	toolCallIds: readonly string[];
	/** Tool result: the id of the call it answers. */
	toolCallId?: string;
	/** Content of the original message, used to rebuild it around the new text. */
	original: unknown;
}

export interface ParsedBlock {
	id: string;
	role: string;
	text: string;
}

export type ContextReplacement = { content: unknown } | null;

export interface ContextEdit {
	targetId: string;
	replacement: ContextReplacement;
}

export type Result<T> = { ok: true; value: T } | { ok: false; error: string };

export interface FreehandStats {
	contextTokens: number | null;
	contextWindow: number;
	inputTokens: number;
	outputTokens: number;
	cacheReadTokens: number;
	cost: number;
	elapsedMs: number;
}

/** The part of a transcript entry that tells when it happened and whether the user wrote it. */
export interface TimedEntry {
	type: string;
	/** ISO time PI stored the entry at. */
	timestamp?: string;
	message?: { role?: string };
}

/**
 * Time the chat spent working, read from the transcript so it survives restarts: a run starts at a user message that
 * follows agent output and lasts until the last entry before the next such message. `openUntil` closes a run that is
 * still going (its last entry is old, but it is working now).
 */
export function workedMsFromEntries(entries: readonly TimedEntry[], openUntil?: number): number {
	let total = 0;
	let start: number | undefined;
	let last: number | undefined;
	let prevUser = false;
	const close = (end: number | undefined) => {
		if (start !== undefined && end !== undefined && end > start) total += end - start;
		start = undefined;
	};
	for (const e of entries) {
		if (e.type !== "message") continue;
		const at = e.timestamp ? Date.parse(e.timestamp) : Number.NaN;
		if (!Number.isFinite(at)) continue;
		const user = e.message?.role === "user";
		// Several user messages in a row (queued while the agent works) belong to one run.
		if (user && !prevUser) {
			close(last);
			start = at;
		}
		prevUser = user;
		last = at;
	}
	close(openUntil !== undefined && start !== undefined ? Math.max(openUntil, last ?? 0) : last);
	return total;
}

/** What a dropped tool result becomes: its call stays in the context, so the result must stay too. */
export const REMOVED_RESULT_TEXT = "[removed by the model to save context]";

const HEADER = /^<<<entry (\S+) (\S+)(?: .*)?$/;
const FOOTER = /^>>>entry (\S*)\s*$/;
const MARKER_LINE = /^\\*(?:<<<|>>>)entry /;
const ESCAPED_MARKER_LINE = /^\\+(?:<<<|>>>)entry /;
const EDITABLE_ROLES: readonly string[] = ["user", "assistant", "toolResult", "custom"];

const ok = <T>(value: T): Result<T> => ({ ok: true, value });
const fail = <T>(error: string): Result<T> => ({ ok: false, error });

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isText = (part: unknown): part is { type: "text"; text: string } => isRecord(part) && part.type === "text" && typeof part.text === "string";

// ---------- export ----------

function partsOf(content: unknown): readonly unknown[] {
	if (typeof content === "string") return [{ type: "text", text: content }];
	return Array.isArray(content) ? content : [];
}

/** The text parts of a message content, joined; pictures, tool calls and thinking are left out. */
export function textOf(content: unknown): string {
	return partsOf(content).filter(isText).map((p) => p.text).join("\n\n");
}

function describeKept(kept: readonly unknown[]): string {
	const calls = kept.filter((p) => isRecord(p) && p.type === "toolCall").map((p) => String((p as { name?: unknown }).name ?? "tool"));
	const images = kept.filter((p) => isRecord(p) && p.type === "image").length;
	const notes = [calls.length ? `keeps tool calls: ${calls.join(", ")}` : "", images ? `keeps ${images} picture(s)` : ""];
	return notes.filter(Boolean).join("; ");
}

/** Read-only text of messages the model may not edit (summaries, shell transcripts). */
function readonlyText(message: Record<string, unknown>): string {
	if (typeof message.summary === "string") return message.summary;
	if (typeof message.command === "string") return `$ ${message.command}\n${typeof message.output === "string" ? message.output : ""}`;
	return textOf(message.content);
}

function editableBlock(id: string, message: Record<string, unknown>): ExportBlock {
	const role = String(message.role);
	const kept = partsOf(message.content).filter((p) => !isText(p));
	const toolCallIds = kept.flatMap((p) => (isRecord(p) && p.type === "toolCall" && typeof p.id === "string" ? [p.id] : []));
	const toolName = role === "toolResult" && typeof message.toolName === "string" ? `result of ${message.toolName}` : "";
	return {
		id,
		role,
		text: textOf(message.content),
		editable: true,
		note: [toolName, describeKept(kept)].filter(Boolean).join("; "),
		kept,
		toolCallIds,
		...(typeof message.toolCallId === "string" ? { toolCallId: message.toolCallId } : {}),
		original: message.content,
	};
}

function readonlyBlock(id: string, messages: readonly Record<string, unknown>[], note = "readonly"): ExportBlock {
	return {
		id,
		role: String(messages[0]?.role ?? "unknown"),
		text: messages.map(readonlyText).join("\n\n"),
		editable: false,
		note,
		kept: [],
		toolCallIds: [],
		original: undefined,
	};
}

/**
 * Blocks for every entry of the model context; system messages (the system prompt) are never exported. Entries in
 * `protectedIds` (the most recent steps) are exported readonly even when they could otherwise be edited.
 */
export function blocksFromProjection(entries: readonly ProjectedEntryLike[], protectedIds: ReadonlySet<string> = new Set()): ExportBlock[] {
	return entries.flatMap((entry) => {
		const messages = entry.messages.filter(isRecord).filter((m) => m.role !== "system");
		if (!messages.length) return [];
		const id = entry.sourceEntry.id;
		const single = messages.length === 1 ? messages[0] : undefined;
		const editable = single !== undefined && (entry.sourceEntry.type === "message" || entry.sourceEntry.type === "custom_message") && EDITABLE_ROLES.includes(String(single.role));
		if (editable && single && protectedIds.has(id)) return [readonlyBlock(id, [single], "readonly (recent)")];
		return [editable && single ? editableBlock(id, single) : readonlyBlock(id, messages)];
	});
}

const escapeLine = (line: string): string => (MARKER_LINE.test(line) ? `\\${line}` : line);
const unescapeLine = (line: string): string => (ESCAPED_MARKER_LINE.test(line) ? line.slice(1) : line);

function renderBlock(block: ExportBlock): string {
	const header = `<<<entry ${block.id} ${block.role}${block.note ? ` ${block.note}` : ""}`;
	const body = block.text ? block.text.split("\n").map(escapeLine) : [];
	return [header, ...body, `>>>entry ${block.id}`].join("\n");
}

/** The whole file: comment header, then one block per entry. */
export function renderContextFile(blocks: readonly ExportBlock[], notes: readonly string[] = []): string {
	const head = [
		"# Bambao FreeHand context. Everything below except these # lines is your model context, oldest first.",
		"# Change the text inside a block to rewrite that message, or delete a whole block (header to footer) to drop it.",
		"# Keep every header and footer line as it is. Blocks marked readonly cannot change. New blocks are not allowed.",
		...notes.map((n) => `# NOTE: ${n.replace(/\r?\n/g, " ")}`),
	];
	return `${[head.join("\n"), ...blocks.map(renderBlock)].join("\n\n")}\n`;
}

// ---------- parse ----------

interface ParseState {
	blocks: ParsedBlock[];
	open: { id: string; role: string; lines: string[]; line: number } | undefined;
}

function parseLine(state: ParseState, line: string, index: number): Result<ParseState> {
	const lineNo = index + 1;
	const { open } = state;
	if (!open) {
		const header = HEADER.exec(line);
		if (header) return ok({ ...state, open: { id: header[1] ?? "", role: header[2] ?? "", lines: [], line: lineNo } });
		if (!line.trim() || line.startsWith("#")) return ok(state);
		return fail(`line ${lineNo}: text outside any block`);
	}
	if (HEADER.test(line)) return fail(`line ${open.line}: block ${open.id} has no ">>>entry ${open.id}" line before the next block`);
	const footer = FOOTER.exec(line);
	if (footer) {
		if (footer[1] !== open.id) return fail(`line ${lineNo}: footer names ${footer[1] || "nothing"} but the open block is ${open.id}`);
		return ok({ blocks: [...state.blocks, { id: open.id, role: open.role, text: open.lines.join("\n") }], open: undefined });
	}
	return ok({ ...state, open: { ...open, lines: [...open.lines, unescapeLine(line)] } });
}

/** Reads the file back into blocks; any structural problem fails the whole file. */
export function parseContextFile(text: string): Result<ParsedBlock[]> {
	const lines = text.replace(/\r\n?/g, "\n").split("\n");
	let state: ParseState = { blocks: [], open: undefined };
	for (const [index, line] of lines.entries()) {
		const next = parseLine(state, line, index);
		if (!next.ok) return next;
		state = next.value;
	}
	if (state.open) return fail(`line ${state.open.line}: block ${state.open.id} is never closed`);
	return ok(state.blocks);
}

// ---------- diff ----------

const same = (a: string, b: string): boolean => a.replace(/\s+$/, "") === b.replace(/\s+$/, "");

function checkParsed(original: ReadonlyMap<string, ExportBlock>, parsed: readonly ParsedBlock[]): string | undefined {
	const seen = new Set<string>();
	for (const block of parsed) {
		const base = original.get(block.id);
		if (!base) return `unknown entry id ${block.id}; only ids from the file may appear`;
		if (seen.has(block.id)) return `entry ${block.id} appears twice`;
		seen.add(block.id);
		if (block.role !== base.role) return `entry ${block.id}: role changed from ${base.role} to ${block.role}`;
		if (!base.editable && !same(block.text, base.text)) return `entry ${block.id} is readonly and was changed`;
	}
	const droppedReadonly = [...original.values()].find((b) => !b.editable && !seen.has(b.id));
	return droppedReadonly ? `entry ${droppedReadonly.id} is readonly and cannot be removed` : undefined;
}

/** The new content of an edited message: the new text where the old text was, every non-text part kept. */
export function rebuildContent(block: ExportBlock, text: string): unknown {
	if (!block.kept.length && (block.role === "user" || block.role === "custom") && typeof block.original === "string") return text;
	const parts = partsOf(block.original);
	const firstText = parts.findIndex(isText);
	const leadingThinking = parts.findIndex((p) => !(isRecord(p) && p.type === "thinking"));
	const at = firstText >= 0 ? firstText : leadingThinking >= 0 ? leadingThinking : parts.length;
	const kept = parts.map((p, i) => ({ p, i })).filter(({ p }) => !isText(p));
	const before = kept.filter(({ i }) => i < at).map(({ p }) => p);
	const after = kept.filter(({ i }) => i >= at).map(({ p }) => p);
	return [...before, { type: "text", text }, ...after];
}

interface Deletions {
	/** Blocks the model removed or emptied. */
	dropped: ReadonlySet<string>;
	/** Tool results whose assistant message was dropped: they go entirely. */
	orphaned: ReadonlySet<string>;
}

function deletionsOf(original: readonly ExportBlock[], parsed: ReadonlyMap<string, ParsedBlock>): Deletions {
	// Emptying a block drops it too, unless it had no text to begin with (an assistant turn that only called tools).
	const dropped = original.filter((b) => {
		const next = parsed.get(b.id);
		return b.editable && (!next || (!next.text.trim() && b.text.trim() !== ""));
	});
	const calls = new Set(dropped.filter((b) => b.role === "assistant").flatMap((b) => [...b.toolCallIds]));
	// A dropped assistant message takes its tool results along; a result alone would answer a call that is gone.
	const orphaned = original.filter((b) => b.role === "toolResult" && b.toolCallId !== undefined && calls.has(b.toolCallId));
	return { dropped: new Set(dropped.map((b) => b.id)), orphaned: new Set(orphaned.map((b) => b.id)) };
}

function editFor(block: ExportBlock, deletions: Deletions, parsed: ReadonlyMap<string, ParsedBlock>): ContextEdit | undefined {
	if (!block.editable) return undefined;
	if (deletions.orphaned.has(block.id)) return { targetId: block.id, replacement: null };
	if (deletions.dropped.has(block.id)) {
		// A result whose call stays must stay as well (providers reject a call without an answer): only its text goes.
		const replacement = block.role === "toolResult" ? { content: rebuildContent(block, REMOVED_RESULT_TEXT) } : null;
		return { targetId: block.id, replacement };
	}
	const next = parsed.get(block.id);
	if (!next || same(next.text, block.text)) return undefined;
	return { targetId: block.id, replacement: { content: rebuildContent(block, next.text.replace(/\s+$/, "")) } };
}

/**
 * Edits that turn `original` (what was written) into `parsed` (what the file says now). Removing an editable block, or
 * emptying its text, drops it; changed text replaces it. Unknown or duplicate ids, changed roles and touched readonly
 * blocks fail the whole file.
 */
export function diffContext(original: readonly ExportBlock[], parsed: readonly ParsedBlock[]): Result<ContextEdit[]> {
	const byId = new Map(original.map((b) => [b.id, b] as const));
	const error = checkParsed(byId, parsed);
	if (error) return fail(error);
	const parsedById = new Map(parsed.map((b) => [b.id, b] as const));
	const deletions = deletionsOf(original, parsedById);
	return ok(
		original.flatMap((b) => {
			const edit = editFor(b, deletions, parsedById);
			return edit ? [edit] : [];
		}),
	);
}

// ---------- prompt ----------

function compact(n: number): string {
	if (!Number.isFinite(n)) return "?";
	if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
	if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
	return String(Math.round(n));
}

function duration(ms: number): string {
	const total = Math.max(0, Math.floor(ms / 1000));
	const h = Math.floor(total / 3600);
	const m = Math.floor((total % 3600) / 60);
	const s = total % 60;
	return h ? `${h}h ${m}m` : m ? `${m}m ${String(s).padStart(2, "0")}s` : `${s}s`;
}

/** One line: context fill, session totals, cost and time spent working. */
export function statusLine(stats: FreehandStats): string {
	const used = stats.contextTokens;
	const share = used !== null && stats.contextWindow > 0 ? ` (${Math.round((used / stats.contextWindow) * 100)}%)` : "";
	const context = `context ${used === null ? "?" : compact(used)} / ${stats.contextWindow > 0 ? compact(stats.contextWindow) : "?"} tokens${share}`;
	const totals = `session in ${compact(stats.inputTokens)} / out ${compact(stats.outputTokens)} / cached ${compact(stats.cacheReadTokens)}`;
	return `${context} · ${totals} · cost $${stats.cost.toFixed(2)} · elapsed ${duration(stats.elapsedMs)}`;
}

/** The tidy limits the prompt section states. */
export interface SectionLimits {
	/** Model calls after a tidy before an unscheduled edit applies. */
	cooldownCalls: number;
	/** Tokens an edit must free. */
	minFreed: number;
}

/** The `freehand` system prompt section: what the mode means, where the file is, and the status line. */
export function freehandSection(path: string, status: string, limits: SectionLimits): string {
	const minFreed = `${Math.round(limits.minFreed / 1_000)}k`;
	return [
		"# FreeHand context",
		"You manage your own context window. Your conversation so far (everything except this system prompt) is saved in",
		`\`${path}\`, one block per message, each headed by its id.`,
		"To keep the context lean, edit that file with your read, edit and write tools (they need no approval for this file;",
		"shell commands on it may be held for approval): shorten a block's text, or delete a whole block to drop that",
		"message. Edits take effect after the current step, and the file is refreshed before each step.",
		"Keep header and footer lines intact; ids cannot be added, changed or reordered, and readonly blocks stay as they are.",
		"Dropping an assistant message drops its tool results too. A malformed edit is undone and you get an error note.",
		"Automatic compaction is off; an emergency compaction runs only if the window would overflow.",
		"Bambao asks you for a tidy pass at good moments (when the prompt cache has expired or a lot has piled up).",
		`At other times edits apply only ${limits.cooldownCalls} model calls after the last tidy; earlier ones are undone with a note.`,
		"If the user asks for a tidy before then, say you cannot tidy yet and when you can.",
		`An edit must free at least about ${minFreed} tokens, and the most recent steps are readonly.`,
		"Editing a block makes everything after it be cached again, so prefer removing or shortening recent bulky output",
		"(logs, install output, large file reads), make all edits in one pass, and keep older blocks unless they are large.",
		`Status: ${status}`,
	].join("\n");
}
