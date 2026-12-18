import type { InlineExtension, ModelRuntime } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { SubagentStep } from "@bambao/protocol";
import type { RunHooks, RunJob } from "./types.ts";

const LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh"] as const;
type Level = (typeof LEVELS)[number];
/** Tools a PI child can be given. Plugin tools live in the parent's extensions and do not reach a child. */
export const PI_CHILD_TOOLS = ["read", "grep", "find", "ls", "bash", "edit", "write"];
/** What the host's extensions add on top of an allowlist: shell_poll / shell_kill go with bash, batch with any read or command tool. */
export function extraTools(picked: readonly string[], hasExtra: boolean): string[] {
	if (!hasExtra) return [];
	const out: string[] = [];
	if (picked.includes("bash")) out.push("shell_poll", "shell_kill");
	if (picked.some((t) => ["read", "grep", "find", "ls", "bash"].includes(t))) out.push("batch");
	return out;
}
/** The tool that lets a PI child put a question to the agent that delegated it; present only when the host can answer. */
export const ASK_PARENT_TOOL = "ask_parent";

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec | undefined => (v && typeof v === "object" && !Array.isArray(v) ? (v as Rec) : undefined);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string => (typeof v === "string" ? v : "");

/** `provider/model:level` → the pieces. A trailing `:level` is only a level when it is one. */
export function splitModel(spec: string): { model: string; level?: Level } {
	const i = spec.lastIndexOf(":");
	const tail = i >= 0 ? spec.slice(i + 1) : "";
	if (i >= 0 && (LEVELS as readonly string[]).includes(tail)) return { model: spec.slice(0, i), level: tail as Level };
	return { model: spec };
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);

const textOf = (content: unknown): string =>
	typeof content === "string"
		? content
		: arr(content)
				.map((b) => str(rec(b)?.text))
				.filter(Boolean)
				.join("\n");

const argText = (args: unknown): string => {
	const o = rec(args);
	if (!o) return "";
	return str(o.command) || str(o.path) || str(o.file_path) || str(o.pattern) || clip(JSON.stringify(o), 300);
};

export interface PiRunnerDeps {
	modelRuntime: ModelRuntime;
	agentDir: string;
	/** The chat's current model, for agents that do not name one. */
	parentModel: () => string | undefined;
	/** The model Settings picks for subagents (`provider/id`); wins over the chat's model when the agent names none. */
	defaultModel?: () => string | undefined;
	parentThinking: () => Level | undefined;
	/**
	 * Extra extensions for one child run (the soft-timeout shell, batch), built by the host because they live in core.
	 * `dispose` runs when the run ends and stops anything the extensions left running.
	 */
	childExtensions?: (cwd: string) => { extensions: InlineExtension[]; dispose: () => void };
}

/** Provider hiccups a child should survive on its own instead of failing the whole delegation. */
const TRANSIENT = /(429|5\d\d|rate.?limit|overloaded|timeout|timed out|ECONNRESET|ETIMEDOUT|socket hang up|fetch failed|stream (closed|ended)|no ready deployment)/i;

/** A failed model call ends the child's turn with an error message instead of throwing; the ones worth retrying are retried here. */
async function retrying<T>(run: () => Promise<T>, signal: AbortSignal, attempts = 2): Promise<T> {
	for (let i = 0; ; i++) {
		try {
			return await run();
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			// A stop or the run's own timeout aborts the signal; "timeout" in that message is not a provider hiccup.
			if (signal.aborted || i >= attempts - 1 || !TRANSIENT.test(message)) throw err;
			await new Promise((r) => setTimeout(r, 1500 * (i + 1)).unref?.());
		}
	}
}

const RESUME = "The last model call failed with a temporary error. Carry on with the task from where you left off; do not redo steps that already succeeded.";

export function createPiRunner(deps: PiRunnerDeps) {
	const find = (spec: string) => {
		const all = deps.modelRuntime.getModels();
		return all.find((m) => `${m.provider}/${m.id}` === spec) ?? all.find((m) => m.id === spec);
	};

	return async function runPi(job: RunJob, hooks: RunHooks, signal: AbortSignal): Promise<string> {
		// Imported here, not at the top: this module is loaded even when the PI packages are not installed.
		const { createAgentSession, DefaultResourceLoader, SessionManager, SettingsManager } = await import("@earendil-works/pi-coding-agent");
		const requested = job.model?.trim() || deps.defaultModel?.() || deps.parentModel() || "";
		const { model: modelSpec, level } = splitModel(requested);
		const model = modelSpec ? find(modelSpec) : undefined;
		if (modelSpec && !model) throw new Error(`找不到模型 ${modelSpec}。请到子代理设置里重新选择，或留空以继承当前对话的模型`);
		if (model) hooks.model(`${model.provider}/${model.id}`);
		const thinking = (job.thinking?.trim() as Level | undefined) || level || deps.parentThinking();

		const def = job.def;
		const extra = deps.childExtensions?.(job.cwd);
		const askParent = hooks.askParent;
		const picked = def.tools.length ? def.tools.filter((t) => PI_CHILD_TOOLS.includes(t)) : undefined;
		// An allowlist has to name the extra tool too, or it would be registered but never offered.
		const tools = picked && [...picked, ...(askParent ? [ASK_PARENT_TOOL] : []), ...extraTools(picked, !!extra)];
		const customTools = askParent
			? [
					{
						name: ASK_PARENT_TOOL,
						label: "询问委派者",
						description:
							"Ask the agent that gave you this task a question (a fact about the project, what it decided, what it wants when the brief is unclear). A parallel copy of it answers from its record, so it is not interrupted and you can keep going. Do not use it for things you can find out yourself.",
						parameters: Type.Object({ question: Type.String({ description: "A specific question, with the context needed to answer it" }) }),
						execute: async (_id: string, params: { question: string }) => {
							const text = await askParent(params.question).catch((err: unknown) => `Could not get an answer: ${err instanceof Error ? err.message : String(err)}`);
							return { content: [{ type: "text" as const, text }], details: {} };
						},
					},
				]
			: undefined;
		const settingsManager = SettingsManager.create(job.cwd, deps.agentDir);
		// A child inherits the app's patience: PI's own 3 retries are not enough on a flaky gateway.
		if (settingsManager.getRetrySettings().maxRetries === 3) settingsManager.applyOverrides({ retry: { maxRetries: 6 } });
		const loader = new DefaultResourceLoader({
			cwd: job.cwd,
			agentDir: deps.agentDir,
			noExtensions: true,
			...(extra ? { extensionFactories: extra.extensions } : {}),
			noPromptTemplates: true,
			noThemes: true,
			noSkills: !def.inheritSkills,
			noContextFiles: !def.inheritProject,
			...(def.prompt.trim() ? (def.mode === "append" ? { appendSystemPrompt: [def.prompt] } : { systemPrompt: def.prompt }) : {}),
		});
		await loader.reload();
		const { session } = await createAgentSession({
			cwd: job.cwd,
			agentDir: deps.agentDir,
			modelRuntime: deps.modelRuntime,
			sessionManager: SessionManager.inMemory(job.cwd),
			settingsManager,
			resourceLoader: loader,
			...(model ? { model } : {}),
			...(thinking && (LEVELS as readonly string[]).includes(thinking) ? { thinkingLevel: thinking } : {}),
			...(tools ? { tools } : {}),
			...(customTools ? { customTools: customTools as never } : {}),
		});
		// A retry must not send the task again: the transcript already holds it and whatever the child did before the
		// error, and a second copy made it start over (and repeat edits or commands).
		let sent = false;
		const prompt = () =>
			retrying(async () => {
				const text = sent ? RESUME : job.task;
				sent = true;
				await session.prompt(text);
				const last = rec([...session.messages].reverse().find((m) => rec(m)?.role === "assistant"));
				if (last?.stopReason === "error") throw new Error(str(last.errorMessage) || "模型请求失败");
				return session.getLastAssistantText()?.trim() ?? "";
			}, signal);

		// A message from the parent lands in the child's running turn, after the tool calls it is making now.
		hooks.inbox?.(async (text) => {
			if (!session.isStreaming) throw new Error("子代理此刻没有在执行，消息没法插入");
			await session.steer(text);
		});

		const open = new Map<string, SubagentStep>();
		const off = session.subscribe((event) => {
			const e = event as unknown as Rec;
			// Any session event (including streamed deltas) is proof the run is alive.
			hooks.touch();
			if (e.type === "message_end") {
				const m = rec(e.message);
				if (m?.role !== "assistant") return;
				for (const b of arr(m.content)) {
					const block = rec(b);
					if (block?.type === "thinking" && str(block.thinking).trim()) hooks.step({ kind: "thinking", text: str(block.thinking) });
					else if (block?.type === "text" && str(block.text).trim()) hooks.step({ kind: "text", text: str(block.text) });
				}
				const total = Number(rec(m.usage)?.totalTokens);
				if (total) hooks.tokens(total);
			} else if (e.type === "tool_execution_start") {
				const step: SubagentStep = { kind: "tool", text: "", tool: str(e.toolName), args: argText(e.args) };
				open.set(str(e.toolCallId), step);
				hooks.step(step);
				hooks.tool(str(e.toolName));
			} else if (e.type === "tool_execution_end") {
				const step = open.get(str(e.toolCallId));
				if (step) {
					step.result = clip(textOf(rec(e.result)?.content), 4000);
					if (e.isError === true) step.isError = true;
					hooks.touch();
				}
			}
		});
		const abort = () => void Promise.resolve(session.abort()).catch(() => {});
		signal.addEventListener("abort", abort, { once: true });
		// If the session ignores abort (a stalled model stream), still let this runner return so cleanup runs.
		const aborted = new Promise<never>((_, reject) => {
			const on = () => reject(signal.reason instanceof Error ? signal.reason : new Error("已停止"));
			if (signal.aborted) on();
			else signal.addEventListener("abort", on, { once: true });
		});
		aborted.catch(() => {});
		try {
			if (signal.aborted) throw new Error("已停止");
			const work = prompt();
			work.catch(() => {});
			const out = await Promise.race([work, aborted]);
			if (signal.aborted) throw new Error("已停止");
			return out;
		} finally {
			signal.removeEventListener("abort", abort);
			off();
			try {
				session.dispose();
			} catch {
				// a session that is already wedged must not keep the run open
			}
		}
	};
}
