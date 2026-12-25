import type { InlineExtension } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { SubagentDetail, SubagentRun, SubagentState, SubagentStep } from "@bambao/protocol";
import type { AgentStore, AgentView, RunnerKind } from "./agents.ts";
import { CLI_BINARY, cliAvailable } from "./cli-runner.ts";
import { DEFAULT_LIMITS, type SubagentLimits } from "./limits.ts";
import type { Runner } from "./types.ts";

export const SUBAGENT_TOOL = "subagent";
/** Progress interval for tool-bus calls; well under the 300s idle limit of Claude Code. */
export const HEARTBEAT_MS = 25_000;

const RESULT_TYPE = "subagent-result";
const DEFAULT_TIMEOUT_MS = 30 * 60_000;
/**
 * A run that reports nothing (no step, streamed delta or tool result) for this long is considered stuck and is aborted.
 * Not counted while a tool is still running: a build or a test suite may print nothing for minutes, and the run's overall
 * timeout bounds it. 5 minutes leaves room for a model that thinks long without streaming (Claude Code's CLI reports a
 * reply only when it is complete, some gateways buffer hidden reasoning).
 */
const IDLE_TIMEOUT_MS = 5 * 60_000;
/** A tool that prints nothing for this long is taken as hung (waiting on an interactive prompt, a dead server). */
const TOOL_IDLE_TIMEOUT_MS = 10 * 60_000;
const IDLE_CHECK_MS = 15_000;
const MAX_STEPS = 400;
const MAX_OUTPUT = 20_000;
/** Longest message one agent may send another. */
const MAX_MESSAGE = 4_000;
/** Steps of a run the progress digest lists, and the characters of a run's record a question may read. */
const DIGEST_STEPS = 6;
const ASK_RECORD_CHARS = 60_000;
const ASK_STEP_CHARS = 1_500;
const ASK_SYSTEM = [
	"You are a subagent, answering a colleague's question while the real you carries on with its task. Your task and your steps so far are inside <record>.",
	"Speak as yourself (\"I\"), from the record: what you were asked, what you did, found and are doing now. Say plainly when the record does not say.",
	"You are a parallel copy: you have no tools and cannot do or change anything, and the real run does not see this exchange. Do not promise to do something.",
	"Be brief and concrete. Reply in the language of the question.",
].join("\n");
const PARTIAL_OUTPUT = 4_000;
const EMIT_MS = 150;

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec | undefined => (v && typeof v === "object" && !Array.isArray(v) ? (v as Rec) : undefined);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);

/** How much of a task brief goes out with the run list; the whole brief comes with `detail()`. */
const LIST_TASK = 200;
/** A run as the list and its updates carry it. */
const listed = (run: SubagentRun): SubagentRun => ({ ...run, task: clip(run.task, LIST_TASK) });
const isDone = (s: SubagentState) => s === "completed" || s === "failed" || s === "stopped";
const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();
const span = (ms: number): string => {
	const sec = Math.max(0, Math.round(ms / 1000));
	return sec < 60 ? `${sec} 秒` : `${Math.floor(sec / 60)} 分 ${sec % 60} 秒`;
};

/** A run as the panel and the saved tool result see it. */
interface Entry {
	run: SubagentRun;
	steps: SubagentStep[];
	output?: string;
	ctrl?: AbortController;
	finished?: Promise<void>;
	/** Set while the runner can take a message (see `RunHooks.inbox`). */
	deliver?: (text: string) => Promise<void> | void;
}

export interface SubagentRuntimeOptions {
	store: AgentStore;
	runners: Record<RunnerKind, Runner>;
	cwd: () => string;
	/** Gets the runs that changed or are new since the last call, never the whole list. */
	emit: (changed: SubagentRun[]) => void;
	/**
	 * The caps in force. Read every time work is admitted, so a change in the settings applies to
	 * the runs that follow without rebuilding the runtime. `maxParallel` is ignored when `capacity`
	 * is given: that gate then spans every chat of the app.
	 */
	limits?: () => SubagentLimits | Promise<SubagentLimits>;
	/** Fixed value used when `limits` is absent (tests, embedders). */
	maxParallel?: number;
	/** Shared slots for the whole app, so three chats do not each start their own batch. */
	capacity?: Capacity;
	/**
	 * One model call without tools, for `ask`: answers a question about a run from its record. Absent when the host has
	 * no model it can call directly; `ask` then says so.
	 */
	answer?: (system: string, prompt: string, signal: AbortSignal) => Promise<string>;
	/**
	 * A running child's question for the agent that delegated it (`from` names the child). Answered in parallel, so the
	 * parent is never interrupted. Absent: children get no way to ask.
	 */
	askParent?: (question: string, from: string, signal: AbortSignal) => Promise<string>;
	/** Overrides of the stall watchdog (tests). */
	idleTimeoutMs?: number;
	toolIdleTimeoutMs?: number;
	idleCheckMs?: number;
}

/** Whether the run is inside a tool call: its last tool step has no result yet. */
/** First readable line of a report, markdown marks stripped, at most 90 characters. */
export function summaryLine(output: string): string {
	const line = output
		.split("\n")
		.map((l) => l.replace(/^[\s>*#-]+/, "").replace(/[*_`]|\[([^\]]*)\]\([^)]*\)/g, "$1").trim())
		.find((l) => l.length > 3 && !/^\S+ \(.*\) — \w+$/.test(l));
	if (!line) return "";
	return line.length > 90 ? `${line.slice(0, 90)}…` : line;
}

/** How many distinct files the run's write/edit calls touched. */
export function countFilesChanged(steps: readonly SubagentStep[]): number {
	const files = new Set<string>();
	for (const s of steps) {
		if (s.kind !== "tool" || !s.tool || !/^(write|edit|multiedit)$/i.test(s.tool)) continue;
		const m = /"(?:file_)?path"\s*:\s*"([^"]+)"/.exec(s.args ?? "");
		if (m?.[1]) files.add(m[1]);
	}
	return files.size;
}

/** Fills the card facts of a finished run from its own record. */
function seal(entry: Entry): void {
	const summary = entry.output ? summaryLine(entry.output) : "";
	if (summary) entry.run.summary = summary;
	entry.run.filesChanged = countFilesChanged(entry.steps);
}

function inTool(steps: readonly SubagentStep[]): boolean {
	for (let i = steps.length - 1; i >= 0; i--) {
		const s = steps[i];
		if (s?.kind === "tool") return s.result === undefined;
	}
	return false;
}

/** A counting semaphore; the runtime takes a slot before a run starts and gives it back when it ends. */
export class Capacity {
	private active = 0;
	private readonly waiting: (() => void)[] = [];
	private readonly limit: () => number;

	constructor(limit: () => number) {
		this.limit = limit;
	}

	get running(): number {
		return this.active;
	}

	private get max(): number {
		return Math.max(1, this.limit());
	}

	/**
	 * Resolves true once a slot is held (the caller must `give()` it back), or false when the
	 * signal aborted first: an aborted waiter leaves the line and holds nothing.
	 */
	take(signal?: AbortSignal): Promise<boolean> {
		if (signal?.aborted) return Promise.resolve(false);
		if (this.active < this.max) {
			this.active++;
			return Promise.resolve(true);
		}
		return new Promise<boolean>((resolve) => {
			const go = () => {
				signal?.removeEventListener("abort", leave);
				this.active++;
				resolve(true);
			};
			const leave = () => {
				const i = this.waiting.indexOf(go);
				if (i >= 0) this.waiting.splice(i, 1);
				resolve(false);
			};
			this.waiting.push(go);
			signal?.addEventListener("abort", leave, { once: true });
		});
	}

	give(): void {
		this.active = Math.max(0, this.active - 1);
		// Wake as many as fit: a raised cap lets several waiters in at once.
		while (this.waiting.length && this.active < this.max) this.waiting.shift()?.();
	}
}

interface Slot {
	agent: string;
	task: string;
	model?: string;
	thinking?: string;
}

const toSlots = (p: Rec): Slot[] => {
	const one = (o: Rec): Slot | undefined => {
		const agent = str(o.agent).trim();
		const task = str(o.task).trim();
		return agent && task ? { agent, task, ...(str(o.model).trim() ? { model: str(o.model).trim() } : {}), ...(str(o.thinking).trim() ? { thinking: str(o.thinking).trim() } : {}) } : undefined;
	};
	const many = arr(p.tasks).map((t) => rec(t)).filter((t): t is Rec => !!t);
	if (many.length) {
		return many.map((t) => one({ model: p.model, thinking: p.thinking, ...t })).filter((s): s is Slot => !!s);
	}
	const single = one(p);
	return single ? [single] : [];
};

export class SubagentRuntime {
	private readonly opts: SubagentRuntimeOptions;
	private readonly runs = new Map<string, Entry>();
	private readonly local: Capacity;
	/** Set on first use; until then the defaults hold. */
	private limits: SubagentLimits = { ...DEFAULT_LIMITS };
	private refreshing: Promise<void> | undefined;
	private flush: ReturnType<typeof setTimeout> | undefined;
	/** Runs to send with the next flush. A long chat holds hundreds, so resending all of them ran the server out of memory. */
	private readonly dirty = new Set<Entry>();
	private disposed = false;
	private send: ((message: { customType: string; content: string; display: boolean; details: unknown }) => void) | undefined;

	constructor(options: SubagentRuntimeOptions) {
		this.opts = options;
		if (options.maxParallel) this.limits = { ...this.limits, maxParallel: options.maxParallel, maxActive: Math.max(options.maxParallel, this.limits.maxActive) };
		this.local = new Capacity(() => this.limits.maxParallel);
		void this.refreshLimits();
	}

	private get capacity(): Capacity {
		return this.opts.capacity ?? this.local;
	}

	/** Re-read the caps; a failed read keeps the previous ones rather than blocking work. */
	private async refreshLimits(): Promise<void> {
		this.refreshing ??= (async () => {
			try {
				if (this.opts.limits) this.limits = await this.opts.limits();
			} catch {
				// keep the last known limits
			} finally {
				this.refreshing = undefined;
			}
		})();
		await this.refreshing;
	}

	/** The caps in force right now, for a caller that wants a fresh read (the tool description, the panel). */
	async currentLimits(): Promise<SubagentLimits> {
		await this.refreshLimits();
		return this.limits;
	}

	private get liveCount(): number {
		let n = 0;
		for (const e of this.runs.values()) if (!isDone(e.run.state)) n++;
		return n;
	}

	// ---------- panel surface ----------

	list(): SubagentRun[] {
		return [...this.runs.values()].map((e) => listed(e.run));
	}

	detail(id: string): SubagentDetail {
		const e = this.runs.get(id);
		if (!e) throw new Error("子代理不存在");
		return { run: { ...e.run }, task: e.run.task, steps: e.steps.map((s) => ({ ...s })), ...(e.output ? { output: e.output } : {}), complete: true };
	}

	stop(id: string): void {
		const e = this.runs.get(id);
		if (!e || isDone(e.run.state)) return;
		if (e.run.state === "queued") this.finish(e, "stopped", undefined, "已停止");
		e.ctrl?.abort();
	}

	dispose(): void {
		this.disposed = true;
		if (this.flush) clearTimeout(this.flush);
		for (const e of this.runs.values()) e.ctrl?.abort();
		this.send = undefined;
	}

	/** Rebuild finished runs from saved tool results; anything unfinished died with the previous process. */
	restore(messages: readonly unknown[]): void {
		const restored: Entry[] = [];
		for (const message of messages) {
			const m = rec(message);
			if (!m) continue;
			const carrier = m.role === "toolResult" && m.toolName === SUBAGENT_TOOL ? m : m.role === "custom" && m.customType === RESULT_TYPE ? m : undefined;
			for (const raw of arr(rec(carrier?.details)?.runs)) {
				const r = rec(raw);
				const run = rec(r?.run) as unknown as SubagentRun | undefined;
				if (!r || !run?.id) continue;
				const state = isDone(run.state) ? run.state : "stopped";
				const entry: Entry = {
					run: { ...run, state, stoppable: false, ...(isDone(run.state) ? {} : { endedAt: run.startedAt, error: "会话重启时已中断" }) },
					steps: arr(r.steps) as SubagentStep[],
					...(str(r.output) ? { output: str(r.output) } : {}),
				};
				if (entry.run.filesChanged === undefined) seal(entry); // saved by an older version
				this.runs.set(run.id, entry);
				restored.push(entry);
			}
		}
		this.changed(...restored);
	}

	// ---------- the tool ----------

	/** The tool as every runtime sees it: one definition, so PI and the tool bus never drift apart. */
	private toolSpec() {
		return {
			name: SUBAGENT_TOOL,
			label: "子代理",
			description:
				"Delegate work to subagents that run in their own context. Run one agent ({agent, task}) or several in parallel ({tasks:[{agent, task}]}). " +
				"Set background:true to return immediately; you are notified when background runs finish. " +
				'Other actions: {action:"list"} shows the available agents and runs, {action:"status", id} reports state and progress (what it is doing now, recent steps), {action:"wait", id}, {action:"stop", id}. ' +
				'{action:"ask", id, question} puts a question to a run: a parallel copy of that agent answers from its record while the real run keeps working, so it is never interrupted; {action:"send", id, message} slips a message into a running PI agent (new facts, a change of plan) and it sees it after its current tool calls. ' +
				"A subagent sees only the task text, so write a self-contained brief. " +
				"Parallel runs share one working folder: give writing agents disjoint files, or they overwrite each other's edits. " +
				this.limitsNote(),
			promptSnippet: `${SUBAGENT_TOOL}: delegate bounded work to subagents (parallel and background supported)`,
			parameters: Type.Object({
				action: Type.Optional(Type.Union([Type.Literal("run"), Type.Literal("list"), Type.Literal("status"), Type.Literal("wait"), Type.Literal("stop"), Type.Literal("ask"), Type.Literal("send")])),
				agent: Type.Optional(Type.String({ description: "Agent name from the list action" })),
				task: Type.Optional(Type.String({ description: "Self-contained brief for the agent" })),
				tasks: Type.Optional(
					Type.Array(
						Type.Object({
							agent: Type.String(),
							task: Type.String(),
							model: Type.Optional(Type.String()),
							thinking: Type.Optional(Type.String()),
						}),
						{ maxItems: 16, description: "Independent jobs to run in parallel" },
					),
				),
				model: Type.Optional(Type.String({ description: "Override the agent's model for this call (provider/model)" })),
				thinking: Type.Optional(Type.String({ description: "off, minimal, low, medium, high or xhigh" })),
				background: Type.Optional(Type.Boolean({ description: "Return immediately and report back when done" })),
				id: Type.Optional(Type.String({ description: "Run id for status, wait, stop, ask and send" })),
				question: Type.Optional(Type.String({ description: "What to know about the run (action ask)" })),
				message: Type.Optional(Type.String({ description: "What to tell the running agent (action send)" })),
				timeoutSec: Type.Optional(Type.Number({ description: "Longest wait for action wait" })),
			}),
		};
	}

	extension(): InlineExtension {
		return {
			name: "bambao:subagents",
			factory: (pi) => {
				this.send = (message) => pi.sendMessage(message, { triggerTurn: true, deliverAs: "followUp" });
				pi.on("session_shutdown", () => this.dispose());
				void this.refreshLimits();
				pi.registerTool({
					...this.toolSpec(),
					execute: async (toolCallId, params, signal) => this.execute(toolCallId, (rec(params) ?? {}) as Rec, signal),
				});
			},
		};
	}

	/**
	 * The same tool for runtimes that reach Bambao's tools over the tool bus (Claude Code, Codex, opencode, ACP).
	 * `deliver` carries the "background runs finished" message into the chat: how it is delivered is the runtime's business.
	 */
	busTool(deliver: (message: { content: string; details: unknown }) => void) {
		this.send = (message) => deliver({ content: message.content, details: message.details });
		void this.refreshLimits();
		return {
			...this.toolSpec(),
			// Waiting is silent, and MCP clients (Claude Code: 300s) abort a call that shows no progress. Send a heartbeat while it runs.
			execute: async (toolCallId: string, params: unknown, signal: AbortSignal | undefined, onUpdate?: (partial: { content: { type: "text"; text: string }[] }) => void) => {
				const started = Date.now();
				const beat = onUpdate
					? setInterval(() => onUpdate({ content: [{ type: "text", text: `子代理运行中，已等待 ${Math.round((Date.now() - started) / 1000)} 秒` }] }), HEARTBEAT_MS)
					: undefined;
				beat?.unref();
				try {
					return await this.execute(toolCallId, (rec(params) ?? {}) as Rec, signal);
				} finally {
					if (beat) clearInterval(beat);
				}
			},
		};
	}

	private limitsNote(): string {
		const { maxParallel, maxBatch, maxActive } = this.limits;
		return `Caps: at most ${maxBatch} jobs per call, ${maxParallel} running at once across the app (the rest wait as queued), and ${maxActive} live runs per chat. Delegating more returns an error instead of running, so split large batches into a few calls.`;
	}

	private async execute(callId: string, p: Rec, signal: AbortSignal | undefined) {
		const action = str(p.action) || "run";
		if (action === "list") return this.reply(await this.roster());
		if (action === "status") return this.reply(this.statusText(str(p.id)));
		if (action === "stop") {
			this.stop(str(p.id));
			return this.reply(`已请求停止 ${str(p.id)}`);
		}
		if (action === "wait") return this.wait(str(p.id), Number(p.timeoutSec), signal);
		if (action === "ask") {
			try {
				return this.reply(await this.ask(str(p.id), str(p.question), signal));
			} catch (err) {
				return this.reply(err instanceof Error ? err.message : String(err), true);
			}
		}
		if (action === "send") {
			try {
				await this.tell(str(p.id), str(p.message), "main");
				return this.reply(`消息已交给 ${str(p.id)}，它会在当前这批工具调用结束后看到。`);
			} catch (err) {
				return this.reply(err instanceof Error ? err.message : String(err), true);
			}
		}

		const slots = toSlots(p);
		if (!slots.length) return this.reply("需要 agent 和 task，或 tasks 数组。先用 action:\"list\" 查看可用的子代理。", true);
		// A job missing its agent or task used to be dropped without a word, so the caller thought it ran.
		const given = arr(p.tasks).length;
		if (given && slots.length < given) {
			const missing = arr(p.tasks)
				.map((t, i) => (str(rec(t)?.agent).trim() && str(rec(t)?.task).trim() ? -1 : i + 1))
				.filter((n) => n > 0);
			return this.reply(`tasks 里第 ${missing.join("、")} 项缺少 agent 或 task，整批都没有启动。补全后再调用。`, true);
		}
		await this.refreshLimits();
		const { maxBatch, maxActive } = this.limits;
		if (slots.length > maxBatch) {
			return this.reply(`一次最多同时委派 ${maxBatch} 个子代理（现在给了 ${slots.length} 个）。拆成几次调用，或用 background:true 分批启动。`, true);
		}
		if (this.liveCount + slots.length > maxActive) {
			return this.reply(
				`这个对话已经有 ${this.liveCount} 个子代理在运行或排队，上限是 ${maxActive} 个。先等它们结束（或用 action:\"list\" 查看、action:\"stop\" 停掉不要的），再启动新的。`,
				true,
			);
		}
		const agents = await this.opts.store.list();
		const bad = slots.find((s) => !agents.some((a) => a.name === s.agent && !a.disabled));
		if (bad) return this.reply(`没有名为 ${bad.agent} 的可用子代理。可用: ${agents.filter((a) => !a.disabled).map((a) => a.name).join(", ")}`, true);

		const background = p.background === true;
		const entries = slots.map((slot, i) => this.launch(callId, i, slot, agents.find((a) => a.name === slot.agent) as AgentView, background));
		this.changed(...entries);

		if (background) {
			const ids = entries.map((e) => e.run.id);
			void Promise.all(entries.map((e) => e.finished)).then(() => this.report(entries));
			return this.reply(`已在后台启动 ${entries.length} 个子代理: ${ids.join(", ")}。完成后会自动通知你，不要轮询。`, false, entries);
		}
		const abort = () => {
			for (const e of entries) this.stop(e.run.id);
		};
		signal?.addEventListener("abort", abort, { once: true });
		try {
			await Promise.all(entries.map((e) => e.finished));
		} finally {
			signal?.removeEventListener("abort", abort);
		}
		return this.reply(this.summary(entries), entries.every((e) => e.run.state !== "completed"), entries);
	}

	private async wait(id: string, timeoutSec: number, signal: AbortSignal | undefined) {
		const e = this.runs.get(id);
		if (!e) return this.reply(`没有找到 ${id}`, true);
		if (e.finished && !isDone(e.run.state)) {
			const limit = new Promise<void>((resolve) => setTimeout(resolve, (Number.isFinite(timeoutSec) && timeoutSec > 0 ? timeoutSec : 600) * 1000).unref());
			const aborted = new Promise<void>((resolve) => signal?.addEventListener("abort", () => resolve(), { once: true }));
			await Promise.race([e.finished, limit, aborted]);
		}
		return this.reply(isDone(e.run.state) ? this.summary([e]) : `${id} 仍在运行`, false, [e]);
	}

	private async roster(): Promise<string> {
		const agents = (await this.opts.store.list()).filter((a) => !a.disabled);
		const lines = agents.map((a) => {
			const via = a.runner === "pi" ? "PI" : a.runner === "claude-code" ? `Claude Code${cliAvailable("claude-code") ? "" : "（未安装）"}` : `Codex${cliAvailable("codex") ? "" : "（未安装）"}`;
			const access = a.runner === "pi" ? (a.tools.length ? `tools: ${a.tools.join(",")}` : "") : a.writable ? "可写" : "只读";
			return `- ${a.name} [${via}${access ? `; ${access}` : ""}${a.model ? `; model: ${a.model}` : ""}]: ${a.description}`;
		});
		const runs = [...this.runs.values()].map((e) => `- ${e.run.id} ${e.run.agent} ${e.run.state}`);
		const { maxParallel, maxBatch, maxActive } = this.limits;
		const caps = `Limits: ${maxParallel} running at once, ${maxActive} live (running + queued) in this chat, ${maxBatch} jobs per call.`;
		return `${caps}\n\nAvailable agents:\n${lines.join("\n") || "(none)"}${runs.length ? `\n\nRuns:\n${runs.join("\n")}` : ""}`;
	}

	private statusText(id: string): string {
		const e = this.runs.get(id);
		if (!e) return `没有找到 ${id}`;
		return `${this.digest(e)}${e.run.error ? `\n错误: ${e.run.error}` : ""}${e.output ? `\n\n${clip(e.output, MAX_OUTPUT)}` : ""}`;
	}

	/** Where a run stands: state, time, effort, what it is doing and its last few steps. */
	private digest(e: Entry): string {
		const r = e.run;
		const begun = r.state === "queued" ? undefined : r.startedAt;
		const facts = [
			begun ? `已运行 ${span((r.endedAt ?? Date.now()) - begun)}` : "排队中",
			`${r.toolCount ?? 0} 次工具调用`,
			...(r.tokens ? [`${r.tokens} tokens`] : []),
			...(r.model ? [r.model] : []),
		];
		const head = `${r.id} ${r.agent}: ${r.state}${r.currentTool ? ` (正在用 ${r.currentTool})` : ""}，${facts.join("，")}`;
		const recent = e.steps
			.filter((s) => s.kind !== "thinking")
			.slice(-DIGEST_STEPS)
			.map((s) => (s.kind === "tool" ? `- 工具 ${s.tool}${s.args ? ` ${clip(oneLine(s.args), 100)}` : ""}${s.result === undefined ? "（进行中）" : s.isError ? "（出错）" : ""}` : s.kind === "message" ? `- 收到${s.from === "user" ? "用户" : "主对话"}的消息: ${clip(oneLine(s.text), 160)}` : `- 说: ${clip(oneLine(s.text), 200)}`));
		return [head, `任务: ${clip(oneLine(r.task), 200)}`, ...(recent.length ? ["最近的步骤:", ...recent] : [])].join("\n");
	}

	/** Progress of every run, or of one, for callers that watch the subagents (the side agent). */
	progress(id?: string): string {
		if (id) return this.statusText(id);
		const all = [...this.runs.values()];
		return all.length ? all.map((e) => this.digest(e)).join("\n\n") : "这个对话还没有委派过子代理。";
	}

	/**
	 * Slips a message into a running agent. Only runners that register an inbox (PI) can take one; the others, and runs
	 * that are not running, throw with the reason so the sender can tell its user.
	 */
	async tell(id: string, text: string, from: "main" | "user"): Promise<void> {
		const e = this.runs.get(id);
		if (!e) throw new Error(`没有找到 ${id}`);
		const message = text.trim();
		if (!message) throw new Error("消息是空的");
		if (message.length > MAX_MESSAGE) throw new Error(`消息太长，最多 ${MAX_MESSAGE} 个字符`);
		if (e.run.state !== "running") throw new Error(`${id} 当前是 ${e.run.state}，只能给运行中的子代理发消息`);
		if (!e.deliver) throw new Error(`${e.run.agent} 用的运行器不支持中途收消息（只有 PI 子代理可以）`);
		await e.deliver(`[Message from ${from === "main" ? "the main agent" : "the user"} while you work]\n${message}`);
		e.steps.push({ kind: "message", text: message, from });
		this.changed(e);
	}

	/** Answers a question put to a run, as a parallel copy of it, from its task and steps. Never reaches the run itself. */
	async ask(id: string, question: string, signal?: AbortSignal): Promise<string> {
		const e = this.runs.get(id);
		if (!e) throw new Error(`没有找到 ${id}`);
		if (!question.trim()) throw new Error("需要 question");
		if (!this.opts.answer) throw new Error("现在没有可以直接调用的模型，用 status 看进度摘要。");
		const steps = e.steps.map((s) => (s.kind === "tool" ? `[tool ${s.tool}] ${s.args ?? ""}${s.result ? `\n=> ${clip(s.result, 600)}` : ""}` : s.kind === "message" ? `[message from ${s.from ?? "main"}] ${s.text}` : `[${s.kind}] ${s.text}`));
		let used = 0;
		const kept: string[] = [];
		for (let i = steps.length - 1; i >= 0 && used < ASK_RECORD_CHARS; i--) {
			const line = clip(steps[i] as string, ASK_STEP_CHARS);
			kept.unshift(line);
			used += line.length;
		}
		const record = [this.digest(e), `Task brief:\n${e.run.task}`, `Steps (${kept.length === steps.length ? "all" : `last ${kept.length} of ${steps.length}`}):\n${kept.join("\n") || "(none yet)"}`, ...(e.output ? [`Final report:\n${clip(e.output, MAX_OUTPUT)}`] : [])].join("\n\n");
		const stopper = new AbortController();
		const stop = () => stopper.abort();
		signal?.addEventListener("abort", stop, { once: true });
		try {
			const text = await this.opts.answer(ASK_SYSTEM, `<record>\n${record}\n</record>\n\n${question.trim()}`, AbortSignal.any([stopper.signal, AbortSignal.timeout(60_000)]));
			return text.trim() || "(没有回答)";
		} finally {
			signal?.removeEventListener("abort", stop);
		}
	}

	private summary(entries: Entry[]): string {
		return entries
			.map((e) => {
				const head = `## ${e.run.agent} (${e.run.id}) — ${e.run.state}`;
				if (e.run.state === "completed") return `${head}\n${clip(e.output || "(没有输出)", MAX_OUTPUT)}`;
				// What the child had worked out before it failed, so the caller can build on it instead of starting over.
				const said = [...e.steps].reverse().find((s) => s.kind === "text")?.text.trim();
				const tools = e.run.toolCount ? `（已调用 ${e.run.toolCount} 次工具）` : "";
				return `${head}\n${e.run.error ?? "未完成"}${tools}${said ? `\n\n中止前最后的回复：\n${clip(said, PARTIAL_OUTPUT)}` : ""}`;
			})
			.join("\n\n");
	}

	private reply(text: string, isError = false, entries?: Entry[]) {
		return {
			content: [{ type: "text" as const, text }],
			details: { runs: (entries ?? []).map((e) => this.record(e)) },
			...(isError ? { isError: true } : {}),
		};
	}

	/** The saved form of a run: enough to show the panel again after a restart. */
	private record(e: Entry) {
		return { run: { ...e.run, stoppable: false }, steps: e.steps.slice(-MAX_STEPS).map((s) => ({ ...s, text: clip(s.text, 6000), ...(s.result ? { result: clip(s.result, 2000) } : {}) })), ...(e.output ? { output: clip(e.output, MAX_OUTPUT) } : {}) };
	}

	private report(entries: Entry[]): void {
		if (this.disposed || !this.send) return;
		this.send({
			customType: RESULT_TYPE,
			content: `Background subagents finished.\n\n${this.summary(entries)}`,
			display: true,
			details: { runs: entries.map((e) => this.record(e)) },
		});
	}

	// ---------- running ----------

	private launch(callId: string, index: number, slot: Slot, def: AgentView, background: boolean): Entry {
		let id = `${callId}#${index}`;
		for (let n = 1; this.runs.has(id); n++) id = `${callId}#${index}.${n}`;
		const entry: Entry = {
			run: { id, callId, agent: def.name, runtime: def.runner, task: clip(slot.task, 6000), state: "queued", background, createdAt: Date.now(), startedAt: Date.now(), stoppable: true, ...(slot.model || def.model ? { model: slot.model || def.model } : {}) },
			steps: [],
			ctrl: new AbortController(),
		};
		this.runs.set(id, entry);
		entry.finished = this.execRun(entry, def, slot).catch(() => {});
		return entry;
	}

	private async execRun(entry: Entry, def: AgentView, slot: Slot): Promise<void> {
		const ctrl = entry.ctrl as AbortController;
		const took = await this.capacity.take(ctrl.signal);
		if (!took || isDone(entry.run.state)) {
			// Stopped while queued: give back a slot we may have just taken, and end the run if stop did not.
			if (took) this.capacity.give();
			if (!isDone(entry.run.state)) this.finish(entry, "stopped", undefined, "已停止");
			return;
		}
		const limit = def.timeoutMin > 0 ? def.timeoutMin * 60_000 : DEFAULT_TIMEOUT_MS;
		const timer = setTimeout(() => ctrl.abort(new Error("timeout")), limit);
		timer.unref();
		// Watchdog: a model stream that stalls without erroring would otherwise leave the run "running" forever.
		// A quiet tool (build, tests, install) is waiting on the machine, not on the model, so it gets the longer limit.
		const modelIdle = this.opts.idleTimeoutMs ?? IDLE_TIMEOUT_MS;
		const toolIdle = this.opts.toolIdleTimeoutMs ?? TOOL_IDLE_TIMEOUT_MS;
		let idleLimit = modelIdle;
		let last = Date.now();
		const watch = setInterval(() => {
			if (ctrl.signal.aborted) return;
			idleLimit = inTool(entry.steps) ? toolIdle : modelIdle;
			if (Date.now() - last > idleLimit) ctrl.abort(new Error("stalled"));
		}, this.opts.idleCheckMs ?? IDLE_CHECK_MS);
		watch.unref();
		// Stop, timeout and stall must end the run even when the runner never settles after being aborted.
		const aborted = new Promise<never>((_, reject) => {
			const on = () => reject(ctrl.signal.reason instanceof Error ? ctrl.signal.reason : new Error("已停止"));
			if (ctrl.signal.aborted) on();
			else ctrl.signal.addEventListener("abort", on, { once: true });
		});
		aborted.catch(() => {});
		entry.run.state = "running";
		entry.run.startedAt = Date.now();
		this.changed(entry);
		try {
			const work = this.opts.runners[def.runner](
				{ def, task: slot.task, cwd: this.opts.cwd(), ...(slot.model || def.model ? { model: slot.model || def.model } : {}), ...((slot.thinking || def.thinking) ? { thinking: slot.thinking || def.thinking } : {}) },
				{
					step: (s) => {
						last = Date.now();
						entry.steps.push(s);
						if (entry.steps.length > MAX_STEPS * 2) entry.steps.splice(0, MAX_STEPS);
						this.changed(entry);
					},
					tool: (name) => {
						last = Date.now();
						entry.run.currentTool = name;
						entry.run.toolCount = (entry.run.toolCount ?? 0) + 1;
						this.changed(entry);
					},
					tokens: (n) => {
						entry.run.tokens = Math.max(entry.run.tokens ?? 0, n);
						this.changed(entry);
					},
					touch: () => {
						last = Date.now();
					},
					model: (name) => {
						entry.run.model = name;
						this.changed(entry);
					},
					inbox: (handler) => {
						entry.deliver = handler;
					},
					...(this.opts.askParent ? { askParent: (question: string) => (this.opts.askParent as NonNullable<SubagentRuntimeOptions["askParent"]>)(question, `subagent ${def.name}`, ctrl.signal) } : {}),
				},
				ctrl.signal,
			);
			work.catch(() => {});
			const output = await Promise.race([work, aborted]);
			this.finish(entry, ctrl.signal.aborted ? "stopped" : "completed", output);
		} catch (err) {
			const reason = ctrl.signal.aborted ? String((ctrl.signal.reason as Error | undefined)?.message) : "";
			const timedOut = reason === "timeout";
			const stalled = reason === "stalled";
			const message = timedOut
				? `超过 ${Math.round(limit / 60_000)} 分钟未完成，已中止`
				: stalled
					? `超过 ${Math.max(1, Math.round(idleLimit / 60_000))} 分钟没有任何进展，已中止`
					: err instanceof Error
						? err.message
						: String(err);
			this.finish(entry, ctrl.signal.aborted && !timedOut && !stalled ? "stopped" : "failed", undefined, message);
		} finally {
			clearTimeout(timer);
			clearInterval(watch);
			this.capacity.give();
		}
	}

	private finish(entry: Entry, state: SubagentState, output?: string, error?: string): void {
		if (isDone(entry.run.state)) return;
		entry.run.state = state;
		entry.run.endedAt = Date.now();
		entry.run.stoppable = false;
		entry.run.currentTool = undefined;
		entry.deliver = undefined;
		if (output !== undefined) entry.output = output;
		if (error && state !== "completed") entry.run.error = clip(error, 600);
		seal(entry);
		this.changed(entry);
	}

	private changed(...entries: readonly Entry[]): void {
		for (const e of entries) this.dirty.add(e);
		if (this.disposed || this.flush || !this.dirty.size) return;
		this.flush = setTimeout(() => {
			this.flush = undefined;
			const runs = [...this.dirty].map((e) => listed(e.run));
			this.dirty.clear();
			if (!this.disposed) this.opts.emit(runs);
		}, EMIT_MS);
		this.flush.unref();
	}
}

export { CLI_BINARY };
