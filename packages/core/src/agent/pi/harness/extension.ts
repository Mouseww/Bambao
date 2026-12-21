// The harness extension: hooks that enforce and inform instead of asking the model nicely.
// Read guard (tool_call), lookup reminder and bookkeeping (tool_result), task list (before_agent_start),
// task anchor after compaction (context), done gate (agent_before_settle), metrics (agent_settled).
import { isAbsolute, resolve } from "node:path";
import type { ExtensionAPI, ExtensionContext, InlineExtension } from "@earendil-works/pi-coding-agent";
import type { PermissionGate } from "../../../permission-gate.ts";
import { BAMBAO_SECTION, PI_DOCS_SECTION } from "../../working-rules.ts";
import { consoleLog, type PiLog } from "../log.ts";
import { anchorText, summarizedUserMessages, withAnchor } from "./anchor.ts";
import type { BranchEntry } from "./branch.ts";
import { detectCheckCommand } from "./check-command.ts";
import { appendMetrics, isCorrection } from "./metrics.ts";
import { ReadGuard } from "./read-guard.ts";
import { gateMessage, LOOKUP_NUDGE, RunState } from "./run-state.ts";
import { lastTodos, todoSection, unfinished } from "./todo-context.ts";
import { TOOL_SEARCH, type ToolScene } from "./tool-groups.ts";

export const DONE_GATE_TYPE = "bambao.doneGate";

export interface HarnessOptions {
	gate: PermissionGate;
	/** JSONL file that gets one line per settled run. */
	metricsFile: string;
	scene: ToolScene;
	subagentTool: string;
	log?: PiLog;
}

const branchOf = (ctx: ExtensionContext): BranchEntry[] => (ctx.sessionManager.getBranch() as unknown as BranchEntry[]) ?? [];
const pathOf = (input: unknown): string => {
	const p = (input as { path?: unknown } | undefined)?.path;
	return typeof p === "string" ? p : "";
};

export class Harness {
	readonly guard = new ReadGuard();
	private run = new RunState();
	private prompt = "";
	private readGuardBlocks = 0;
	private toolSearchCalls = 0;
	private anchorInjected = false;
	/** Anchor text per compaction entry id: it only changes when a new compaction happens. */
	private anchorCache: { id: string; text: string | undefined } | undefined;

	private readonly opts: HarnessOptions;

	constructor(opts: HarnessOptions) {
		this.opts = opts;
	}

	private get log(): PiLog {
		return this.opts.log ?? consoleLog;
	}

	/** The FreeHand context file is the model's own notes: it is read and rewritten freely. */
	private isContextFile(path: string, cwd: string): boolean {
		const file = this.opts.gate.contextFile;
		if (!file || !path) return false;
		const abs = isAbsolute(path) ? path : resolve(cwd, path);
		return process.platform === "win32" ? abs.toLowerCase() === file.toLowerCase() : abs === file;
	}

	extension(): InlineExtension {
		return { name: "bambao:harness", factory: (pi) => this.register(pi) };
	}

	private register(pi: ExtensionAPI): void {
		pi.on("session_start", () => {
			if (this.opts.scene !== "coding") return;
			if (!pi.getAllTools().some((t) => t.name === TOOL_SEARCH)) return;
			const active = pi.getActiveTools();
			if (!active.includes(TOOL_SEARCH)) pi.setActiveTools([...active, TOOL_SEARCH]);
		});

		pi.on("before_agent_start", (event, ctx) => {
			if (event.messageType === "user" && typeof event.prompt === "string") this.prompt = event.prompt;
			const sections = event.systemPromptOptions.sections;
			sections.bambao = BAMBAO_SECTION;
			// Overwrites PI's own `docs` section by name; an empty value would not remove it.
			sections.docs = PI_DOCS_SECTION;
			const section = todoSection(lastTodos(branchOf(ctx)));
			if (section) sections.task_list = section;
		});

		pi.on("context", (event, ctx) => {
			if (!event.messages.some((m) => (m as { role: string }).role === "compactionSummary")) return;
			const text = this.anchorFor(branchOf(ctx));
			if (!text) return;
			this.anchorInjected = true;
			return { messages: withAnchor(event.messages as never[], text) };
		});

		pi.on("tool_call", async (event, ctx) => {
			const path = pathOf(event.input);
			if (this.isContextFile(path, ctx.cwd)) return;
			const reason = await this.guard.check(event.toolName, path, ctx.cwd);
			if (!reason) return;
			this.readGuardBlocks++;
			return { block: true, reason };
		});

		pi.on("tool_result", async (event, ctx) => {
			const input = (event.input ?? {}) as Record<string, unknown>;
			const name = event.toolName;
			if (!event.isError && (name === "read" || name === "edit" || name === "write")) await this.guard.remember(pathOf(input), ctx.cwd);
			if (name === TOOL_SEARCH) this.toolSearchCalls++;
			const nudge = this.run.toolDone(name, input, event.isError, this.opts.subagentTool);
			if (!nudge || this.opts.gate.mode === "plan") return;
			return { content: [...event.content, { type: "text" as const, text: `\n${LOOKUP_NUDGE}` }] };
		});

		pi.on("agent_before_settle", async (event, ctx) => {
			if (this.run.gated || event.outcome !== "completed" || !event.context.canContinue) return;
			if (this.opts.gate.mode === "plan") return;
			const message = await this.gateFor(ctx);
			if (!message) return;
			this.run.gated = true;
			return { entries: [{ type: "custom_message" as const, customType: DONE_GATE_TYPE, content: message, display: false }], continue: true };
		});

		// The run state lives until the run has fully settled: a gate continuation is part of the same run,
		// so resetting on agent_start could let the gate fire again and again.
		pi.on("agent_settled", async (event, ctx) => {
			if (!event.aborted) await this.writeMetrics(ctx).catch((err: unknown) => this.log.warn(`harness metrics: ${String(err)}`));
			this.resetRun();
		});
	}

	private anchorFor(branch: BranchEntry[]): string | undefined {
		const id = branch.findLast((e) => e.type === "compaction")?.id;
		if (!id) return undefined;
		if (this.anchorCache?.id !== id) this.anchorCache = { id, text: anchorText(summarizedUserMessages(branch)) };
		return this.anchorCache.text;
	}

	/** Unattended runs without shell access cannot run a check, so only their task list is held to account. */
	private async gateFor(ctx: ExtensionContext): Promise<string | undefined> {
		const { unattended } = this.opts.gate;
		const canCheck = !unattended || unattended === "full";
		const unchecked = canCheck && this.run.unchecked;
		const open = unfinished(lastTodos(branchOf(ctx)) ?? []).map((t) => t.content);
		if (!unchecked && !open.length) return undefined;
		const found = unchecked ? await detectCheckCommand(this.run.changed, ctx.cwd).catch(() => undefined) : undefined;
		const commandDir = found && resolve(found.dir) !== resolve(ctx.cwd) ? found.dir : undefined;
		return gateMessage({ unchecked, changed: this.run.changed, command: found?.command, commandDir, openTodos: open });
	}

	private async writeMetrics(ctx: ExtensionContext): Promise<void> {
		const model = ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : undefined;
		await appendMetrics(this.opts.metricsFile, {
			at: new Date().toISOString(),
			sessionId: ctx.sessionManager.getSessionId(),
			model,
			editFails: this.run.editFails,
			readGuardBlocks: this.readGuardBlocks,
			gateNudges: this.run.gated ? 1 : 0,
			unverifiedFinish: this.run.gated && this.run.unchecked,
			scoutCalls: this.run.delegated,
			directReads: this.run.lookups,
			anchorInjected: this.anchorInjected,
			toolSearchCalls: this.toolSearchCalls,
			userCorrection: isCorrection(this.prompt),
		});
	}

	private resetRun(): void {
		this.run = new RunState();
		this.readGuardBlocks = 0;
		this.toolSearchCalls = 0;
		this.anchorInjected = false;
		this.prompt = "";
	}
}
