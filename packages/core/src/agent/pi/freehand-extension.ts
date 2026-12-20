// FreeHand context mode, PI wiring: one controller per session. Before a run and before every step it writes the model
// context to a file; at the end of a step that ran tools it reads the file back and hands the edits to PI as context
// edits at the turn boundary (PI appends them and refreshes the context itself). Bambao decides when to tidy: a run that
// starts while a tidy is due gets a hidden tidy instruction. Long sessions can clear selected old tool results by id.
// While FreeHand is on it also refuses threshold compaction, so only PI's
// overflow recovery can compact.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { FREEHAND_TOOL, freehandParams, page, planTidy } from "./freehand-operations.ts";
import { dirname } from "node:path";
import type { ExtensionAPI, ExtensionContext, InlineExtension } from "@earendil-works/pi-coding-agent";
import { consoleLog, type PiLog } from "./log.ts";
import { blocksFromProjection, diffContext, type ExportBlock, type FreehandStats, freehandSection, parseContextFile, renderContextFile, statusLine, type TimedEntry, workedMsFromEntries } from "./freehand.ts";
import { prunableAfter, prunableBlocks, prunableTotal } from "./freehand-nudge.ts";
import {
	askDetails,
	batchCandidates,
	lastBulkyReplyId,
	type TidyAskDetails,
	DEFAULT_TIDY_LIMITS,
	editableBulkiest,
	FREEHAND_SCHEDULE_ENTRY,
	FREEHAND_TIDY_ASK_TYPE,
	isTidyDue,
	protectedEntryIds,
	type ScheduleState,
	scheduleStateOf,
	type TidyLimits,
	tidyAskText,
	tidyPassProtectedIds,
} from "./freehand-schedule.ts";
import { buildTidy, FREEHAND_TIDY_ENTRY } from "./freehand-tidy.ts";

/** Custom type of the hidden note that tells the model its edit was undone. */
export const FREEHAND_NOTE_TYPE = "bambao.freehand";
/** Name of the system prompt section the controller writes. */
export const FREEHAND_SECTION = "freehand";

/** What the controller needs from its session. */
export interface FreehandHost {
	/** FreeHand is the session's context mode right now. */
	active(): boolean;
	/** Context and session totals (without elapsed time, which the controller measures). */
	stats(): Omit<FreehandStats, "elapsedMs">;
	/** The chat's transcript (current branch); lets elapsed time survive restarts. Without it only this process's runs count. */
	branch?(): readonly TimedEntry[];
	recall?(id: string): string | undefined;
}

type Projection = ReturnType<ExtensionContext["sessionManager"]["buildSessionProjection"]>;
type BoundaryEntries =
	| { type: "context_edit"; targetId: string; replacement: { content: never } | null }
	| { type: "custom_message"; customType: string; content: string; display: boolean }
	| { type: "custom"; customType: string; data: unknown };

/** The hidden tidy instruction, as before_agent_start returns it (PI places it right after the user's message). */
interface TidyAsk {
	customType: string;
	content: string;
	display: boolean;
	details: TidyAskDetails;
}

/** What the controller reads from PI's turn_end event: the step's reply and its tool results. */
interface StepEnd {
	message?: unknown;
	toolResults: readonly unknown[];
	messageEntryId?: string;
	toolResultEntryIds?: readonly string[];
}

/** File system calls, replaceable in tests. */
export interface FreehandFs {
	read(path: string): Promise<string>;
	write(path: string, text: string): Promise<void>;
}

const nodeFs: FreehandFs = {
	read: (path) => readFile(path, "utf8"),
	write: async (path, text) => {
		await mkdir(dirname(path), { recursive: true });
		await writeFile(path, text, "utf8");
	},
};

const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export class FreehandController {
	readonly file: string;
	private readonly fs: FreehandFs;
	private host: FreehandHost | undefined;
	/** The blocks and text last written; edits are measured against them. */
	private written: { text: string; blocks: ExportBlock[] } | undefined;
	private workedMs = 0;
	/** The entries this process saw, standing in for the transcript when the host keeps none. */
	private localBranch: readonly unknown[] = [];
	/** Steps left in which an edit counts as the scheduled tidy; 0 outside a scheduled tidy. */
	private tidyWindow = 0;
	private batchIds = new Set<string>();
	private pending?: ReturnType<typeof planTidy>;
	/** True while a run is starting: its user message is not in the context yet. */
	private promptPending = false;
	private runStartedAt: number | undefined;
	private readonly now: () => number;
	private readonly log: PiLog;
	private readonly limits: TidyLimits;

	constructor(opts: { file: string; fs?: FreehandFs; now?: () => number; log?: PiLog; limits?: Partial<TidyLimits> }) {
		this.file = opts.file;
		this.fs = opts.fs ?? nodeFs;
		this.now = opts.now ?? Date.now;
		this.log = opts.log ?? consoleLog;
		this.limits = { ...DEFAULT_TIDY_LIMITS, ...opts.limits };
	}

	/** Connects the session once it exists (the extension is built before it). */
	bind(host: FreehandHost): void {
		this.host = host;
	}

	private get active(): boolean {
		return this.host?.active() ?? false;
	}

	/** Time the chat spent in runs, the current one included: from the transcript when the host has one, else this process's runs. */
	elapsedMs(): number {
		const branch = this.host?.branch?.();
		if (branch) return workedMsFromEntries(branch, this.runStartedAt === undefined ? undefined : this.now());
		return this.workedMs + (this.runStartedAt === undefined ? 0 : this.now() - this.runStartedAt);
	}

	status(): string {
		const base = this.host?.stats() ?? { contextTokens: null, contextWindow: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cost: 0 };
		return statusLine({ ...base, elapsedMs: this.elapsedMs() });
	}

	/** Writes the current context to the file unless it already says exactly that. */
	async export(projection: Projection, notes: readonly string[] = []): Promise<void> {
		const blocks = blocksFromProjection(projection.entries, this.protectedIds(projection.entries));
		const text = renderContextFile(blocks, notes);
		if (this.written?.text === text) return;
		await this.fs.write(this.file, text);
		this.written = { text, blocks };
	}

	/**
	 * Reads the file after a step and returns what PI should append at the turn boundary: the context edits, or, for a
	 * malformed file, a hidden note (the file is then rewritten from the real context).
	 */
	async collectEdits(projection: Projection): Promise<BoundaryEntries[]> {
		const pending = this.pending;
		this.pending = undefined;
		const written = this.written;
		if (!written) return [];
		let text: string;
		try {
			text = await this.fs.read(this.file);
		} catch {
			return this.reject(projection, "the context file was missing or unreadable, so it was written again");
		}
		if (text === written.text && !pending) return [];
		if (pending && text !== written.text) return this.reject(projection, "do not mix freehand_context and file edits in one step");
		const parsed = pending ? undefined : parseContextFile(text);
		const diff = parsed ? (parsed.ok ? diffContext(written.blocks, parsed.value) : parsed) : { ok: true as const, value: pending! };
		if (!diff.ok) return this.reject(projection, diff.error);
		const live = new Set(projection.entries.map((e) => e.sourceEntry.id));
		const stale = diff.value.find((edit) => !live.has(edit.targetId));
		if (stale) return this.reject(projection, `entry ${stale.targetId} is no longer in the context`);
		// The next export (next step or run) refreshes the file from the edited context.
		this.written = { ...written, text: "" };
		return diff.value.map((edit) => ({ type: "context_edit", targetId: edit.targetId, replacement: edit.replacement as { content: never } | null }));
	}

	private async reject(projection: Projection, reason: string): Promise<BoundaryEntries[]> {
		const note = `FreeHand: your edit of ${this.file} was not applied (${reason}). The file was restored from the real context; edit it again if needed.`;
		try {
			this.written = undefined;
			await this.export(projection, [`last edit rejected: ${reason}`]);
		} catch (err) {
			this.log.warn(`FreeHand: rewriting the context file failed: ${errorText(err)}`);
		}
		return [{ type: "custom_message", customType: FREEHAND_NOTE_TYPE, content: note, display: false }];
	}

	/** The chat's transcript when the host keeps one, else the entries this process saw. */
	private branch(): readonly unknown[] {
		return this.host?.branch?.() ?? this.localBranch;
	}

	private schedule(): ScheduleState {
		return scheduleStateOf(this.branch(), this.file);
	}

	/** Mirrors entries into the local transcript; a host with its own transcript stores them itself. */
	private remember(...entries: readonly unknown[]): void {
		if (!this.host?.branch) this.localBranch = [...this.localBranch, ...entries];
	}

	/** Readonly entries of the export: a few during a scheduled tidy pass, else the most recent steps. */
	private protectedIds(entries: Projection["entries"]): ReadonlySet<string> {
		return this.tidyWindow > 0 ? tidyPassProtectedIds(entries, this.promptPending) : protectedEntryIds(entries, this.limits.protectedSteps);
	}

	/**
	 * The hidden tidy instruction for a run that is about to start, when a tidy is due and the cooldown allows it. The
	 * bulky trigger and the listed blocks only count what the model can edit in that pass.
	 */
	private tidyAsk(projection: Projection): TidyAsk | undefined {
		const entries = projection.entries;
		const editable = prunableTotal(prunableBlocks(entries));
		const blocks = prunableBlocks(entries, tidyPassProtectedIds(entries, true));
		const state = this.schedule();
		const passState = { ...state, bulkiestStep: editableBulkiest(state.steps, blocks) };
		const reason = isTidyDue({ state: passState, editable, now: this.now(), limits: this.limits });
		if (!reason || !blocks.length) return undefined;
		const candidates = batchCandidates(blocks, this.host?.stats().contextTokens ?? null);
		this.batchIds = new Set(candidates.map((b) => b.id));
		const content = tidyAskText({ file: this.file, status: this.status(), blocks, candidates, limits: this.limits });
		const details = askDetails(editable, lastBulkyReplyId(state.steps, blocks, this.limits));
		return { customType: FREEHAND_TIDY_ASK_TYPE, content, display: false, details };
	}

	/** The edits of one step plus, when any were made, the record of them for the UI (stored by PI with them). */
	private async stepEntries(projection: Projection, step: StepEnd): Promise<BoundaryEntries[]> {
		const entries = await this.collectEdits(projection);
		const edits = entries.flatMap((e) => (e.type === "context_edit" ? [{ targetId: e.targetId, replacement: e.replacement }] : []));
		if (!edits.length) return entries;
		const at = this.now();
		const tidy = buildTidy({
			id: `tidy-${step.messageEntryId ?? at}`,
			at,
			entries: projection.entries,
			edits,
			anchor: step.toolResults[step.toolResults.length - 1] ?? step.message,
			contextTokens: this.host?.stats().contextTokens ?? null,
		});
		// After a tidy the growth baseline follows the new size, so the next tidy needs new growth.
		const baseline = prunableAfter(prunableBlocks(projection.entries), edits);
		const records: BoundaryEntries[] = [
			{ type: "custom", customType: FREEHAND_TIDY_ENTRY, data: tidy },
			{ type: "custom", customType: FREEHAND_SCHEDULE_ENTRY, data: { baseline } },
		];
		this.tidyWindow = 0;
		this.remember(...records);
		return [...entries, ...records];
	}

	/** Mirrors a finished step into the local transcript (the host's transcript already holds it). */
	private rememberStep(step: StepEnd): void {
		const timestamp = new Date(this.now()).toISOString();
		const ids = [step.messageEntryId, ...(step.toolResultEntryIds ?? [])];
		const messages = [step.message, ...step.toolResults].map((message, i) => ({ type: "message", id: ids[i], timestamp, message }));
		this.remember(...messages.filter((m) => m.message !== undefined));
	}

	private async onTurnEnd(step: StepEnd, ctx: ExtensionContext): Promise<{ entries: never } | undefined> {
		this.rememberStep(step);
		const entries = step.toolResults.length ? await this.stepEntries(ctx.sessionManager.buildSessionProjection(), step) : [];
		this.tidyWindow = Math.max(0, this.tidyWindow - 1);
		return entries.length ? { entries: entries as never } : undefined;
	}

	private async onAgentStart(event: { systemPromptOptions: { sections: Record<string, string> }; prompt?: unknown }, ctx: ExtensionContext): Promise<{ message: TidyAsk } | undefined> {
		const ask = this.tidyAsk(ctx.sessionManager.buildSessionProjection());
		// The window opens before the export, so the file already shows the tidy pass's readonly set.
		if (ask) this.tidyWindow = this.limits.windowSteps;
		this.promptPending = true;
		await this.safeExport(ctx);
		this.promptPending = false;
		// Mutate in place like the plugin context bridge; returning `systemPrompt` would freeze the prompt for later handlers.
		event.systemPromptOptions.sections[FREEHAND_SECTION] = freehandSection(this.file, this.status());
		if (typeof event.prompt === "string") this.remember({ type: "message", timestamp: new Date(this.now()).toISOString(), message: { role: "user", content: event.prompt } });
		if (!ask) return undefined;
		this.remember({ type: "custom_message", customType: ask.customType, details: ask.details });
		// PI appends a returned message right after the user's message, so the model reads it before working on the request.
		return { message: ask };
	}

	private async safeExport(ctx: ExtensionContext): Promise<void> {
		try {
			await this.export(ctx.sessionManager.buildSessionProjection());
		} catch (err) {
			this.written = undefined;
			this.log.warn(`FreeHand: writing the context file failed: ${errorText(err)}`);
		}
	}

	private register(pi: ExtensionAPI): void {
		pi.registerTool({
			name: FREEHAND_TOOL,
			label: "FreeHand",
			defaultActive: false,
			description: "Manage this chat's tool-result text. Send operations with entry id and action. Single inspect (current numbered text) or recall (original text after tidying), optional start/end lines and column, 1-based. Or batch drop, summarize with summary, extract with sorted inclusive keepLines pairs. Omit to keep. Never combine with context file edits in the same step.",
			parameters: freehandParams,
			execute: async (_id, { operations }) => {
				if (!this.active || !this.written?.text) throw new Error("FreeHand unavailable");
				const op = operations[0];
				if (!op) throw new Error("Empty operations");
				let text: string;
				if (op.action === "inspect" || op.action === "recall") {
					if (operations.length !== 1) throw new Error("Read one result at a time");
					const source = op.action === "recall" ? this.host?.recall?.(op.id) : this.written.blocks.find((b) => b.id === op.id && b.role === "toolResult")?.text;
					if (source === undefined) throw new Error("No matching result in this branch");
					text = page(source, op);
				} else {
					if (this.pending) throw new Error("Only one batch per step");
					this.pending = planTidy(this.written.blocks, operations, this.tidyWindow && this.batchIds.size ? this.batchIds : undefined);
					text = "Staged for step end. Recall original text by id: " + operations.map((o) => o.id).join(" ");
				}
				return { content: [{ type: "text", text }], details: {} };
			},
		});
		pi.on("agent_start", () => {
			this.runStartedAt = this.now();
		});
		pi.on("agent_settled", () => {
			if (this.runStartedAt !== undefined) this.workedMs += this.now() - this.runStartedAt;
			this.runStartedAt = undefined;
			this.pending = undefined;
			this.tidyWindow = 0;
		});
		pi.on("before_agent_start", async (event, ctx) => {
			if (!this.active) return undefined;
			return this.onAgentStart(event as never, ctx);
		});
		pi.on("turn_start", async (_event, ctx) => {
			if (this.active) await this.safeExport(ctx);
		});
		pi.on("turn_end", async (event, ctx) => (this.active ? this.onTurnEnd(event, ctx) : undefined));
		// Only PI's overflow recovery may compact while the model manages its own context; manual /compact stays allowed.
		pi.on("session_before_compact", (event) => (this.active && event.reason === "threshold" ? { cancel: true } : undefined));
	}

	extension(): InlineExtension {
		return { name: "bambao:freehand", factory: (pi: ExtensionAPI) => this.register(pi) };
	}
}
