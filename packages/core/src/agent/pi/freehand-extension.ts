// FreeHand context mode, PI wiring: one controller per session. Before a run and before every step it writes the model
// context to a file; at the end of a step that ran tools it reads the file back and hands the edits to PI as context
// edits at the turn boundary (PI appends them and refreshes the context itself). While FreeHand is on it also refuses
// threshold compaction, so only PI's overflow recovery can compact.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { ExtensionAPI, ExtensionContext, InlineExtension } from "@earendil-works/pi-coding-agent";
import { consoleLog, type PiLog } from "./log.ts";
import { blocksFromProjection,diffContext, type ExportBlock, type FreehandStats, freehandSection, parseContextFile, renderContextFile, statusLine, type TimedEntry, workedMsFromEntries } from "./freehand.ts";
import { decideNudge, FREEHAND_NUDGE_ENTRY, lastNudgeLevel, nudgeLevel, prunableAfter, prunableBlocks, stepToolTokens } from "./freehand-nudge.ts";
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
}

type Projection = ReturnType<ExtensionContext["sessionManager"]["buildSessionProjection"]>;
type BoundaryEntries =
	| { type: "context_edit"; targetId: string; replacement: { content: never } | null }
	| { type: "custom_message"; customType: string; content: string; display: boolean }
	| { type: "custom"; customType: string; data: unknown };

/** What the controller reads from PI's turn_end event: the step's reply and its tool results. */
interface StepEnd {
	message?: unknown;
	toolResults: readonly unknown[];
	messageEntryId?: string;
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
	/** Highest nudged level when the host keeps no transcript. */
	private localNudgedLevel = 0;
	private runStartedAt: number | undefined;
	private readonly now: () => number;
	private readonly log: PiLog;

	constructor(opts: { file: string; fs?: FreehandFs; now?: () => number; log?: PiLog }) {
		this.file = opts.file;
		this.fs = opts.fs ?? nodeFs;
		this.now = opts.now ?? Date.now;
		this.log = opts.log ?? consoleLog;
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
		const blocks = blocksFromProjection(projection.entries);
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
		const written = this.written;
		if (!written) return [];
		let text: string;
		try {
			text = await this.fs.read(this.file);
		} catch {
			return this.reject(projection, "the context file was missing or unreadable, so it was written again");
		}
		if (text === written.text) return [];
		const parsed = parseContextFile(text);
		const diff = parsed.ok ? diffContext(written.blocks, parsed.value) : parsed;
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

	/** The highest prunable-size level already nudged: from the transcript when the host has one, else this process's. */
	private nudgedLevel(): number {
		const branch = this.host?.branch?.();
		return branch ? lastNudgeLevel(branch) : this.localNudgedLevel;
	}

	/** The entry that remembers a new nudge level; none when the level did not change. */
	private levelEntries(level: number): BoundaryEntries[] {
		if (level === this.nudgedLevel()) return [];
		this.localNudgedLevel = level;
		return [{ type: "custom", customType: FREEHAND_NUDGE_ENTRY, data: { level } }];
	}

	/** A reminder to tidy, as a hidden note the next model call sees, when the step crossed a size level or was bulky. */
	private nudgeEntries(projection: Projection, step: StepEnd): BoundaryEntries[] {
		const decision = decideNudge({ blocks: prunableBlocks(projection.entries), lastLevel: this.nudgedLevel(), stepToolTokens: stepToolTokens(step.message, step.toolResults, this.file) });
		const level = this.levelEntries(decision.level);
		if (!decision.text) return level;
		const note = `FreeHand status: ${this.status()}. ${decision.text}`;
		return [...level, { type: "custom_message", customType: FREEHAND_NOTE_TYPE, content: note, display: false }];
	}

	/** The edits of one step plus, when any were made, the record of them for the UI (stored by PI with them). */
	private async stepEntries(projection: Projection, step: StepEnd): Promise<BoundaryEntries[]> {
		const entries = await this.collectEdits(projection);
		const edits = entries.flatMap((e) => (e.type === "context_edit" ? [{ targetId: e.targetId, replacement: e.replacement }] : []));
		if (!entries.length) return this.nudgeEntries(projection, step);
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
		// After a tidy the level follows the new size, so the next reminder comes at the next full level.
		const level = nudgeLevel(prunableAfter(prunableBlocks(projection.entries), edits));
		return [...entries, { type: "custom", customType: FREEHAND_TIDY_ENTRY, data: tidy }, ...this.levelEntries(level)];
	}

	private async safeExport(ctx: ExtensionContext): Promise<void> {
		try {
			await this.export(ctx.sessionManager.buildSessionProjection());
		} catch (err) {
			this.log.warn(`FreeHand: writing the context file failed: ${errorText(err)}`);
		}
	}

	private register(pi: ExtensionAPI): void {
		pi.on("agent_start", () => {
			this.runStartedAt = this.now();
		});
		pi.on("agent_settled", () => {
			if (this.runStartedAt !== undefined) this.workedMs += this.now() - this.runStartedAt;
			this.runStartedAt = undefined;
		});
		pi.on("before_agent_start", async (event, ctx) => {
			if (!this.active) return;
			await this.safeExport(ctx);
			// Mutate in place like the plugin context bridge; returning `systemPrompt` would freeze the prompt for later handlers.
			event.systemPromptOptions.sections[FREEHAND_SECTION] = freehandSection(this.file, this.status());
		});
		pi.on("turn_start", async (_event, ctx) => {
			if (this.active) await this.safeExport(ctx);
		});
		pi.on("turn_end", async (event, ctx) => {
			if (!this.active || !event.toolResults.length) return;
			const entries = await this.stepEntries(ctx.sessionManager.buildSessionProjection(), event);
			return entries.length ? { entries: entries as never } : undefined;
		});
		// Only PI's overflow recovery may compact while the model manages its own context; manual /compact stays allowed.
		pi.on("session_before_compact", (event) => (this.active && event.reason === "threshold" ? { cancel: true } : undefined));
	}

	extension(): InlineExtension {
		return { name: "bambao:freehand", factory: (pi: ExtensionAPI) => this.register(pi) };
	}
}
