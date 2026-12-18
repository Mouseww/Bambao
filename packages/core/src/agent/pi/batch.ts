// `batch`: several independent calls in one tool call, run side by side. Every call goes through PI's own tool
// pipeline (`ctx.executeTool`), so permission checks, plan mode and mode tool lists apply to each one exactly as if
// the model had issued it alone.
import type { InlineExtension } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

export const BATCH_TOOL = "batch";
/** Calls running at the same time. */
export const BATCH_CONCURRENCY = 4;
export const BATCH_MAX_CALLS = 16;
/** Text budget for the whole answer; each call gets an equal share (never less than MIN_SHARE). */
const TOTAL_CHARS = 60_000;
const MIN_SHARE = 3_000;
/** Tools a batch may hold without further checks. Anything else must declare itself read-only. */
const ALLOWED = new Set(["read", "grep", "find", "ls", "bash", "powershell", "shell_poll"]);

interface Call {
	tool: string;
	args?: Record<string, unknown>;
}

interface Outcome {
	tool: string;
	ok: boolean;
	text: string;
	ms: number;
}

/** Keeps the start and the end of long text, which is where commands print their verdict. */
export function clipMiddle(text: string, max: number): string {
	if (text.length <= max) return text;
	const head = Math.floor(max * 0.4);
	const tail = max - head;
	return `${text.slice(0, head)}\n... [${text.length - max} characters cut] ...\n${text.slice(-tail)}`;
}

/** Runs `fn` over `items` with at most `limit` in flight; results keep the order of `items`. */
export async function pool<T, R>(items: readonly T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
	const results = new Array<R>(items.length);
	let next = 0;
	const worker = async () => {
		while (next < items.length) {
			const i = next++;
			results[i] = await fn(items[i] as T, i);
		}
	};
	await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
	return results;
}

export function formatBatch(calls: readonly Call[], outcomes: readonly Outcome[]): string {
	const share = Math.max(MIN_SHARE, Math.floor(TOTAL_CHARS / Math.max(outcomes.length, 1)));
	const failed = outcomes.filter((o) => !o.ok).length;
	const parts = outcomes.map((o, i) => {
		const status = o.ok ? "ok" : "ERROR";
		return `### [${i + 1}] ${calls[i]?.tool} ${status} (${(o.ms / 1000).toFixed(1)}s)\n${clipMiddle(o.text.trim() || "(no output)", share)}`;
	});
	return `${outcomes.length} calls, ${outcomes.length - failed} ok, ${failed} failed.\n\n${parts.join("\n\n")}`;
}

export function batchExtension(): InlineExtension {
	return {
		name: "bambao:batch",
		factory: (pi) => {
			pi.registerTool({
				name: BATCH_TOOL,
				label: "batch",
				description:
					`Run several INDEPENDENT calls at once instead of one after another (up to ${BATCH_MAX_CALLS}, ${BATCH_CONCURRENCY} at a time). ` +
					"Allowed: read, grep, find, ls, bash/powershell commands, shell_poll and read-only tools. Not allowed: edit, write, batch inside batch. " +
					"Calls must not depend on each other's result or touch the same files. One failing call does not stop the others. " +
					"Each call is permission-checked on its own, and the results come back in the order given.",
				promptSnippet: "batch: run independent reads / searches / shell commands side by side in one call",
				promptGuidelines: [
					"When you need several things that do not depend on each other (reading files, searching, running independent commands), request them together with one `batch` call (or several tool calls in one message) instead of one by one.",
				],
				parameters: Type.Object({
					calls: Type.Array(
						Type.Object({
							tool: Type.String({ description: "Tool name, for example read, grep, bash" }),
							args: Type.Optional(Type.Record(Type.String(), Type.Unknown(), { description: "Arguments exactly as that tool takes them" })),
						}),
						{ minItems: 1, maxItems: BATCH_MAX_CALLS },
					),
				}),
				// The batch itself only forwards; the permission check happens for every nested call.
				annotations: { readOnlyHint: true },
				async execute(_id, params, signal, _onUpdate, ctx) {
					const readOnly = new Set(
						ctx.tools.filter((t) => (t as { annotations?: { readOnlyHint?: boolean } }).annotations?.readOnlyHint === true).map((t) => t.name),
					);
					const outcomes = await pool(params.calls, BATCH_CONCURRENCY, async (call): Promise<Outcome> => {
						const started = Date.now();
						if (call.tool === BATCH_TOOL || !(ALLOWED.has(call.tool) || readOnly.has(call.tool))) {
							return { tool: call.tool, ok: false, ms: 0, text: `"${call.tool}" cannot run inside a batch (not a read or command tool). Call it on its own.` };
						}
						try {
							const out = await ctx.executeTool(call.tool, call.args ?? {}, { signal });
							const text = out.result.content.map((c) => (c.type === "text" ? c.text : "[image omitted]")).join("\n");
							return { tool: call.tool, ok: !out.isError, ms: out.durationMs ?? Date.now() - started, text };
						} catch (err) {
							return { tool: call.tool, ok: false, ms: Date.now() - started, text: err instanceof Error ? err.message : String(err) };
						}
					});
					return { content: [{ type: "text" as const, text: formatBatch(params.calls, outcomes) }], details: { calls: params.calls.length, failed: outcomes.filter((o) => !o.ok).length } };
				},
			});
		},
	};
}
