// FreeHand tidy schedule: when Bambao asks for a tidy, which edits it lets through, and the controller wiring of both.
import { describe, expect, it } from "vitest";
import type { ProjectedEntryLike } from "../src/agent/pi/freehand.ts";
import { freehandParams } from "../src/agent/pi/freehand-operations.ts";
import { FREEHAND_NOTE_TYPE, FreehandController, type FreehandFs } from "../src/agent/pi/freehand-extension.ts";
import { FREEHAND_NUDGE_ENTRY, type PrunableBlock } from "../src/agent/pi/freehand-nudge.ts";
import {
	cooldownLeft,
	askDetails,
	editableBulkiest,
	lastBulkyReplyId,
	FREEHAND_SCHEDULE_ENTRY,
	FREEHAND_TIDY_ASK_TYPE,
	isTidyDue,
	PROTECTED_STEPS,
	protectedEntryIds,
	type ScheduleState,
	type TidyAskDetails,
	scheduleStateOf,
	batchCandidates,
	TIDY_BULKY_STEP,
	TIDY_COLD_MS,
	TIDY_COOLDOWN_CALLS,
	TIDY_GROWTH,
	TIDY_MIN_GROWTH,
	tidyAskText,
	tidyPassProtectedIds,
} from "../src/agent/pi/freehand-schedule.ts";
import { FREEHAND_TIDY_ENTRY } from "../src/agent/pi/freehand-tidy.ts";
import { estimateTranscript } from "../src/agent/pi/tokens.ts";

const FILE = "/data/pi/s1/context.md";
const NOW = Date.UTC(2026, 11, 16, 12, 0, 0);
const words = (n: number) => [{ type: "text", text: "word ".repeat(n) }];
const iso = (ms: number) => new Date(ms).toISOString();

// ---------- branch builders ----------
const reply = (at: number, content: unknown[] = []) => ({ type: "message", timestamp: iso(at), message: { role: "assistant", content } });
const replies = (n: number, at: number) => Array.from({ length: n }, () => reply(at));
const toolResult = (callId: string, n: number, at = NOW) => ({ type: "message", timestamp: iso(at), message: { role: "toolResult", toolCallId: callId, content: words(n) } });
const userMsg = (at = NOW) => ({ type: "message", timestamp: iso(at), message: { role: "user", content: "go on" } });
const tidyEntry = { type: "custom", customType: FREEHAND_TIDY_ENTRY, data: {} };
const scheduleEntry = (baseline: number, extra: object = {}) => ({ type: "custom", customType: FREEHAND_SCHEDULE_ENTRY, data: { baseline, ...extra } });
const askEntry = (details: object = {}) => ({ type: "custom_message", customType: FREEHAND_TIDY_ASK_TYPE, content: "tidy", display: false, details });
const call = (id: string, args: object = {}) => ({ type: "toolCall", id, name: "bash", arguments: args });

const state = (over: Partial<ScheduleState> = {}): ScheduleState => ({
	callsSinceTidy: TIDY_COOLDOWN_CALLS,
	callsSinceAsk: TIDY_COOLDOWN_CALLS,
	lastAssistantAt: NOW,
	baseline: 0,
	bulkiestStep: 0,
	steps: [],
	...over,
});

// ---------- projection builders ----------
const entry = (id: string, message: object): ProjectedEntryLike => ({ sourceEntry: { id, type: "message" }, messages: [message] });
const assistantE = (id: string, callId?: string, text = "") =>
	entry(id, { role: "assistant", content: [...(text ? [{ type: "text", text }] : []), ...(callId ? [call(callId)] : [])] });
const resultE = (id: string, callId: string, n: number) => entry(id, { role: "toolResult", toolCallId: callId, toolName: "bash", content: words(n) });

/** A chat: one user message, a step with a big result (r1, editable), then three more steps (protected). */
const chat = (bigWords = 30_000): ProjectedEntryLike[] => [
	entry("u0", { role: "user", content: "build it" }),
	assistantE("a1", "c1"),
	resultE("r1", "c1", bigWords),
	assistantE("a2", "c2"),
	resultE("r2", "c2", 10),
	assistantE("a3", "c3", "running tests"),
	resultE("r3", "c3", 10),
	assistantE("a4", undefined, "done"),
];

describe("tidy constants", () => {
	it("are the decided values", () => {
		expect([TIDY_COLD_MS, TIDY_MIN_GROWTH, TIDY_GROWTH, TIDY_BULKY_STEP, TIDY_COOLDOWN_CALLS, PROTECTED_STEPS]).toEqual([300_000, 20_000, 40_000, 20_000, 20, 3]);
	});
});

describe("scheduleStateOf", () => {
	it("is empty for an empty branch", () => {
		expect(scheduleStateOf([], FILE)).toEqual({ callsSinceTidy: 0, callsSinceAsk: 0, lastAssistantAt: undefined, baseline: 0, bulkiestStep: 0, steps: [] });
	});

	it("counts model calls since the last tidy and the last instruction, and keeps the last reply time", () => {
		const branch = [...replies(7, NOW - 1000), tidyEntry, scheduleEntry(40_000), ...replies(3, NOW - 500), askEntry({ baseline: 55_000 }), userMsg(), reply(NOW)];
		expect(scheduleStateOf(branch, FILE)).toMatchObject({ callsSinceTidy: 4, callsSinceAsk: 1, lastAssistantAt: NOW, baseline: 55_000 });
	});

	it("takes the baseline from the newest tidy or instruction, and still parses old level fields and nudge entries", () => {
		const nudge = (level: unknown) => ({ type: "custom", customType: FREEHAND_NUDGE_ENTRY, data: { level } });
		expect(scheduleStateOf([nudge(2), askEntry({ level: 3 })], FILE).baseline).toBe(0);
		expect(scheduleStateOf([askEntry({ baseline: 70_000 }), tidyEntry, scheduleEntry(10, { level: 1 })], FILE).baseline).toBe(10);
		expect(scheduleStateOf([scheduleEntry(10), askEntry({ baseline: 90_000 })], FILE).baseline).toBe(90_000);
		expect(scheduleStateOf([scheduleEntry(10), scheduleEntry(Number.NaN)], FILE).baseline).toBe(10);
	});

	it("lists the steps since the last tidy by entry id, leaving context file reads out of their results", () => {
		const withId = <T extends object>(id: string, e: T) => ({ ...e, id });
		const branch = [
			withId("a1", reply(NOW, [call("c1"), call("cf", { path: FILE })])),
			withId("r1", toolResult("c1", 10)),
			withId("rf", toolResult("cf", 10)),
			withId("a2", reply(NOW)),
		];
		expect(scheduleStateOf(branch, FILE).steps).toEqual([{ replyId: "a1", resultIds: ["r1"] }]);
		expect(scheduleStateOf([...branch, tidyEntry], FILE).steps).toEqual([]);
	});

	it("starts sizes over at a compaction but keeps the call counters", () => {
		const branch = [scheduleEntry(150_000), reply(NOW, [call("b")]), { ...toolResult("b", 20_000), id: "rb" }, { type: "compaction", id: "k" }, reply(NOW)];
		expect(scheduleStateOf(branch, FILE)).toMatchObject({ callsSinceTidy: 2, callsSinceAsk: 2, baseline: 0, bulkiestStep: 0, steps: [] });
	});

	it("an instruction covers the bulky steps up to its reply id and moves the baseline", () => {
		const step = (id: string) => [{ ...reply(NOW, [call(`c${id}`)]), id: `a${id}` }, { ...toolResult(`c${id}`, 20_000), id: `r${id}` }];
		const branch = [...step("1"), ...step("2"), askEntry({ bulkyReplyId: "a1", baseline: 33_000 })];
		const s = scheduleStateOf(branch, FILE);
		expect(s.steps.map((x) => x.replyId)).toEqual(["a2"]);
		expect(s.baseline).toBe(33_000);
		expect(s.bulkiestStep).toBeGreaterThan(TIDY_BULKY_STEP);
		expect(scheduleStateOf([...branch, askEntry({ bulkyReplyId: "a2" })], FILE)).toMatchObject({ steps: [], bulkiestStep: 0 });
		// An unknown id drops nothing.
		expect(scheduleStateOf([...step("1"), askEntry({ bulkyReplyId: "zz" })], FILE).steps).toHaveLength(1);
	});

	it("reads a long transcript in linear time", () => {
		const long = Array.from({ length: 20_000 }, (_, i) => (i % 2 ? { ...toolResult(`c${i}`, 1), id: `r${i}` } : { ...reply(NOW, [call(`c${i + 1}`)]), id: `a${i}` }));
		const started = performance.now();
		expect(scheduleStateOf(long, FILE).steps).toHaveLength(10_000);
		expect(performance.now() - started).toBeLessThan(2_000);
	});

	it("finds the bulkiest step since the last tidy, leaving out reads of the context file", () => {
		const big = [reply(NOW, [call("b1")]), toolResult("b1", 20_000)];
		const tokens = estimateTranscript([big[1]?.message]);
		expect(scheduleStateOf(big, FILE).bulkiestStep).toBe(tokens);
		expect(scheduleStateOf([...big, tidyEntry, ...replies(2, NOW)], FILE).bulkiestStep).toBe(0);
		const read = [reply(NOW, [call("r", { path: FILE })]), toolResult("r", 20_000)];
		expect(scheduleStateOf(read, FILE).bulkiestStep).toBe(0);
	});
});

describe("isTidyDue", () => {
	const due = (s: ScheduleState, editable: number, now = NOW) => isTidyDue({ state: s, editable, now });

	it("is held back by the cooldown, counted from the last tidy or the last instruction", () => {
		const cold = { lastAssistantAt: NOW - TIDY_COLD_MS - 1 };
		expect(due(state(cold), 300_000)).toBe("growth");
		expect(due(state({ ...cold, callsSinceTidy: 19 }), 300_000)).toBeNull();
		expect(due(state({ ...cold, callsSinceAsk: 19 }), 300_000)).toBeNull();
	});

	it("is due on a cold cache only with 20k of growth since the baseline", () => {
		const cold = state({ lastAssistantAt: NOW - TIDY_COLD_MS - 1, baseline: 50_000 });
		expect(due(cold, 70_000)).toBe("cold");
		expect(due(cold, 69_999)).toBeNull();
		expect(due(state({ lastAssistantAt: NOW - TIDY_COLD_MS, baseline: 0 }), 30_000)).toBeNull();
		expect(due(state({ lastAssistantAt: undefined }), 30_000)).toBeNull();
	});

	it("is due once the editable context grew 40k since the baseline, cold cache or not", () => {
		expect(due(state(), 40_000)).toBe("growth");
		expect(due(state(), 39_999)).toBeNull();
		expect(due(state({ baseline: 100_000 }), 139_999)).toBeNull();
		expect(due(state({ baseline: 100_000 }), 140_000)).toBe("growth");
	});

	it("is due after a step with over 20k of tool output", () => {
		expect(due(state({ bulkiestStep: TIDY_BULKY_STEP + 1 }), 30_000)).toBe("bulky");
		expect(due(state({ bulkiestStep: TIDY_BULKY_STEP }), 30_000)).toBeNull();
	});
});

describe("edit limits", () => {
	it("cooldownLeft and editsAllowed", () => {
		expect(cooldownLeft(5)).toBe(15);
		expect(cooldownLeft(25)).toBe(0);
	});

	it("protects the last three steps and the newest user message with the custom messages after it", () => {
		expect([...protectedEntryIds(chat())].sort()).toEqual(["a2", "a3", "a4", "r2", "r3", "u0"]);
		const withAsk = [...chat(), entry("u9", { role: "user", content: "next" }), entry("n1", { role: "custom", customType: "x", content: "ask" })];
		expect(protectedEntryIds(withAsk).has("n1")).toBe(true);
		expect(protectedEntryIds(withAsk).has("u0")).toBe(false);
		expect(protectedEntryIds(chat(), 0).size).toBe(0);
		expect(protectedEntryIds([entry("u1", { role: "user", content: "hi" })])).toEqual(new Set(["u1"]));
	});

	it("during a tidy pass protects only the newest user message, the instruction after it and the previous final text reply", () => {
		const next = [...chat(), entry("u9", { role: "user", content: "next" }), entry("n1", { role: "custom", customType: FREEHAND_TIDY_ASK_TYPE, content: "tidy" })];
		expect([...tidyPassProtectedIds(next)].sort()).toEqual(["a4", "n1", "u9"]);
		// While the run is starting the new user message is not in the context yet: only the last text reply is.
		expect([...tidyPassProtectedIds(chat(), true)]).toEqual(["a4"]);
		expect(tidyPassProtectedIds([entry("u1", { role: "user", content: "hi" })])).toEqual(new Set(["u1"]));
		expect(tidyPassProtectedIds([], true).size).toBe(0);
	});

	it("lastBulkyReplyId and askDetails", () => {
		const blocks: PrunableBlock[] = [
			{ id: "r1", label: "", tokens: 25_000, recent: false },
			{ id: "r2", label: "", tokens: 3_000, recent: false },
			{ id: "r3", label: "", tokens: 21_000, recent: false },
		];
		const steps = [{ replyId: "a1", resultIds: ["r1"] }, { replyId: "a3", resultIds: ["r3"] }, { replyId: "a2", resultIds: ["r2"] }];
		expect(lastBulkyReplyId(steps, blocks)).toBe("a3");
		expect(lastBulkyReplyId(steps.slice(2), blocks)).toBeUndefined();
		expect(askDetails(50_000, "a3")).toEqual({ baseline: 50_000, bulkyReplyId: "a3" });
		expect(askDetails(250_000, undefined)).toEqual({ baseline: 250_000 });
	});

	it("editableBulkiest sums each step's results that are still editable, at their current size", () => {
		const blocks: PrunableBlock[] = [
			{ id: "r1", label: "", tokens: 25_000, recent: false },
			{ id: "r2", label: "", tokens: 3_000, recent: false },
		];
		expect(editableBulkiest([{ replyId: "a1", resultIds: ["r1", "r2"] }, { replyId: "a3", resultIds: ["gone"] }], blocks)).toBe(28_000);
		expect(editableBulkiest([{ replyId: "a3", resultIds: ["gone"] }], blocks)).toBe(0);
		expect(editableBulkiest([], blocks)).toBe(0);
	});

	it("tidyAskText asks for one pass first, lists the largest blocks and the limits", () => {
		const blocks: PrunableBlock[] = [{ id: "r1", label: "bash: npm i", tokens: 37_000, recent: false }];
		const text = tidyAskText({ file: FILE, status: "STATUS", blocks });
		expect(text).toContain("tidy your context FIRST");
		expect(text).toContain(`edit ${FILE},`);
		expect(text).not.toMatch(/\bonce\b|at least/);
		expect(text).toContain("r1 bash: npm i 37k (older)");
		expect(text).toContain("only the newest user message, this note and your previous final reply are readonly");
		expect(text).toContain("continue with it directly");
		expect(text).not.toContain(String.fromCharCode(0x2014));
	});
});

// ---------- controller ----------

type Handler = (event: any, ctx: any) => unknown;
type Out = { entries: { type: string; customType?: string; content?: string; data?: any; targetId?: string }[] } | undefined;

function setup(opts: { recall?: (id: string) => string | undefined; branch?: unknown[]; entries?: ProjectedEntryLike[]; now?: number } = {}) {
	const files = new Map<string, string>();
	const fs: FreehandFs = {
		read: async (path) => {
			const text = files.get(path);
			if (text === undefined) throw new Error("ENOENT");
			return text;
		},
		write: async (path, text) => void files.set(path, text),
	};
	const controller = new FreehandController({ file: FILE, fs, now: () => opts.now ?? NOW, log: { warn: () => undefined } });
	const branch = opts.branch;
	controller.bind({
		active: () => true,
		...(opts.recall ? { recall: opts.recall } : {}),
		stats: () => ({ contextTokens: 50_000, contextWindow: 200_000, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cost: 0 }),
		...(branch ? { branch: () => branch as never } : {}),
	});
	const handlers = new Map<string, Handler[]>();
	let execute!: (id: string, params: { operations: unknown[] }) => Promise<{ content: { text: string }[] }>;
	const run = (...operations: unknown[]) => execute("call", { operations });
	(controller.extension() as { factory: (pi: unknown) => void }).factory({ registerTool: (tool: { execute: typeof execute }) => { execute = tool.execute; }, on: (name: string, fn: Handler) => void handlers.set(name, [...(handlers.get(name) ?? []), fn]) });
	let entries = opts.entries ?? chat();
	const setEntries = (next: ProjectedEntryLike[]) => void (entries = next);
	const ctx = { sessionManager: { buildSessionProjection: () => ({ entries, messages: [] }) } };
	const fire = async (name: string, event: object = {}) => (await Promise.all((handlers.get(name) ?? []).map((fn) => fn({ type: name, ...event }, ctx))))[0];
	const start = async () => {
		const event = { messageType: "user", prompt: "next task", systemPromptOptions: { sections: {} as Record<string, string> } };
		return (await fire("before_agent_start", event)) as { message: { customType: string; content: string; display: boolean; details: TidyAskDetails } } | undefined;
	};
	const edit = (fn: (text: string) => string) => files.set(FILE, fn(files.get(FILE) ?? ""));
	const endStep = async () => (await fire("turn_end", { message: { role: "assistant", content: [] }, toolResults: [{ role: "toolResult", toolCallId: "t" }], messageEntryId: "a9" })) as Out;
	return { controller, files, fire, start, edit, endStep, setEntries, run };
}

const withoutBlock = (text: string, id: string): string => text.replace(new RegExp(`<<<entry ${id} [^\\n]*\\n[\\s\\S]*?>>>entry ${id}\\n?`), "");
const withBody = (text: string, id: string, body: string): string => text.replace(new RegExp(`(<<<entry ${id} [^\\n]*\\n)[\\s\\S]*?(>>>entry ${id})`), `$1${body}\n$2`);
const coldBranch = () => replies(20, NOW - TIDY_COLD_MS - 1);
/** Editable size of a projection whose entries are all editable (no protection when the growth is measured). */
const total = (entries: ProjectedEntryLike[]): number => estimateTranscript(entries.flatMap((e) => e.messages));

describe("FreehandController tidy schedule", () => {
	it("uses a fixed-length homogeneous array for Claude's Draft 2020-12 schema, not tuple items", () => {
		const actions = freehandParams.properties.operations.items.anyOf;
		const extract = actions.find((s) => "keepLines" in s.properties);
		expect(extract?.properties).toMatchObject({ keepLines: { items: {
			type: "array", minItems: 2, maxItems: 2, items: { type: "integer", minimum: 1 },
		} } });
	});
	const longChat = () => Array.from({ length: 10 }, (_, i) => [assistantE(`a${i}`, `c${i}`), resultE(`r${i}`, `c${i}`, 20_000)]).flat();

	it("clears multiple old results in one tool call above 200k, leaving their calls intact", async () => {
		const h = setup({ branch: coldBranch(), entries: longChat() });
		const ask = await h.start();
		expect(ask?.message.content).toContain("freehand_context");
		expect(ask?.message.content).not.toContain("r9 ");
		await h.run({ action: "drop", id: "r0" }, { action: "drop", id: "r1" });
		const out = await h.endStep();
		const edits = out?.entries.filter((e) => e.type === "context_edit");
		expect(edits?.map((e) => e.targetId)).toEqual(["r0", "r1"]);
		expect(edits?.[0]).toMatchObject({ replacement: { content: [{ type: "text" }] } });
		expect(out?.entries.find((e) => e.customType === FREEHAND_SCHEDULE_ENTRY)?.data.baseline).toBeLessThan(total(longChat()) - 40_000);
	});

	it("rejects a whole batch containing a recent result", async () => {
		const h = setup({ branch: coldBranch(), entries: longChat() });
		await h.start();
		await expect(h.run({ action: "drop", id: "r0" }, { action: "drop", id: "r9" })).rejects.toThrow("r9");
		expect(await h.endStep()).toBeUndefined();
	});

	it("keeps selected lines verbatim alongside a summary and a drop; invalid ranges stage nothing", async () => {
		const entries = longChat();
		entries[1] = entry("r0", { role: "toolResult", toolCallId: "c0", content: "noise".repeat(10000) + "\n  x = 2;\nunused\nerror 42" });
		const h = setup({ branch: coldBranch(), entries });
		await h.start();
		expect((await h.run({ id: "r0", action: "inspect", start: 2, end: 2 })).content[0]?.text).toContain("2:   x = 2;");
		await expect(h.run({ id: "r1", action: "drop" }, { id: "r0", action: "extract", keepLines: [[2, 4], [3, 3]] })).rejects.toThrow("overlapping");
		await h.run({ id: "r0", action: "extract", keepLines: [[2, 2], [4, 4]] }, { id: "r1", action: "summarize", summary: "OK" }, { id: "r2", action: "drop" });
		const edits = (await h.endStep())?.entries.filter((e) => e.type === "context_edit");
		expect(edits?.map((e) => e.targetId)).toEqual(["r0", "r1", "r2"]);
		expect(edits?.[0]).toMatchObject({ replacement: { content: [{ type: "text", text: "[r0 lines 2-2]\n  x = 2;\n[r0 lines 4-4]\nerror 42" }] } });
		expect(edits?.[1]).toMatchObject({ replacement: { content: [{ text: "[Summary r1] OK" }] } });
	});

	it("recalls bounded pages of original output without mutating context", async () => {
		const h = setup({ recall: (id) => id === "r1" ? "private line\n" + "z".repeat(15000) + "end" : undefined });
		await h.start();
		const first = (await h.run({ action: "recall", id: "r1", start: 2 })).content[0]!.text;
		expect(first).not.toContain("private line");
		expect(first.length).toBeLessThan(12100);
		const column = Number(first.match(/column=(\d+)/)?.[1]);
		expect((await h.run({ action: "recall", id: "r1", start: 2, column })).content[0]!.text).toContain("zend");
		await expect(h.run({ action: "recall", id: "unknown" })).rejects.toThrow("No matching");
		expect(await h.endStep()).toBeUndefined();
	});

	it("only shortlists older tool results, bounded at 64, starting at 200k", () => {
		const blocks = Array.from({ length: 100 }, (_, i) => ({ id: `r${i}`, tokens: 500, recent: false, toolResult: true, label: "log" }));
		expect(batchCandidates(blocks, 199_999)).toEqual([]);
		expect(batchCandidates(blocks, 200_000)).toHaveLength(64);
		expect(batchCandidates([{ ...blocks[0]!, toolResult: false }], 200_000)).toEqual([]);
	});

	it("asks for a tidy pass first, as a hidden message, when the cache went cold and the context grew", async () => {
		const h = setup({ branch: coldBranch() });
		const out = await h.start();
		expect(out?.message).toMatchObject({ customType: FREEHAND_TIDY_ASK_TYPE, display: false, details: { baseline: total(chat()) } });
		expect(out?.message.content).toContain("tidy your context FIRST");
		expect(out?.message.content).toMatch(/Blocks by size: r1 bash: word word.* 38k \(/);
		// The previous final reply stays readonly in the pass, so it is not listed; the earlier steps are.
		expect(out?.message.content).not.toMatch(/\ba4 /);
		expect(out?.message.content).toMatch(/\ba3 running tests/);
	});

	it("asks after 40k of growth since the baseline (not at 39,999), without a cold cache", async () => {
		const size = total(chat());
		const after = (baseline: number) => setup({ branch: [askEntry({ baseline }), ...replies(20, NOW)] }).start();
		expect((await after(size - TIDY_GROWTH))?.message.details).toEqual({ baseline: size });
		expect(await after(size - TIDY_GROWTH + 1)).toBeUndefined();
		// From chat start (baseline 0) a big context asks; the default chat (~38k) does not.
		expect(await setup({ branch: replies(20, NOW), entries: chat(100_000) }).start()).toBeDefined();
		expect(await setup({ branch: replies(20, NOW) }).start()).toBeUndefined();
	});

	it("does not repeat a declined growth ask until another 40k piled up, and a tidy resets the baseline", async () => {
		const big = chat(100_000);
		const ask = await setup({ branch: replies(20, NOW), entries: big }).start();
		const declined = [...replies(20, NOW), askEntry(ask?.message.details), ...replies(20, NOW)];
		expect(await setup({ branch: declined, entries: big }).start()).toBeUndefined();
		expect(await setup({ branch: declined, entries: [...big, resultE("r9", "c9", 32_000)] }).start()).toBeDefined();
		// A tidy stores the size right after it; growth counts from there, also after a restart.
		const tidied = [...replies(20, NOW), tidyEntry, scheduleEntry(total(big) - 39_000), ...replies(20, NOW)];
		expect(await setup({ branch: tidied, entries: big }).start()).toBeUndefined();
		expect(await setup({ branch: [...tidied.slice(0, 21), scheduleEntry(total(big) - 40_000), ...replies(20, NOW)], entries: big }).start()).toBeDefined();
	});

	it("asks after a bulky step, without a cold cache", async () => {
		// The branch step that produced r1 (37k tokens, editable in the pass) is bulky.
		const step = (resultId: string) => [{ ...reply(NOW, [call("c1")]), id: "a1" }, { ...toolResult("c1", 10), id: resultId }];
		const bulky = await setup({ branch: [...step("r1"), ...replies(20, NOW)] }).start();
		expect(bulky?.message.customType).toBe(FREEHAND_TIDY_ASK_TYPE);
		expect(await setup({ branch: replies(20, NOW) }).start()).toBeUndefined();
	});

	it("counts a bulky step only by output the pass can still edit, at its current size", async () => {
		// The step's result is no longer in the context (or was already shortened): nothing to tidy, no ask.
		const step = [{ ...reply(NOW, [call("c1")]), id: "a1" }, { ...toolResult("c1", 20_000), id: "gone" }];
		expect(await setup({ branch: [...step, ...replies(20, NOW)] }).start()).toBeUndefined();
		const short = [{ ...reply(NOW, [call("c1")]), id: "a1" }, { ...toolResult("c1", 20_000), id: "r1" }];
		expect(await setup({ branch: [...short, ...replies(20, NOW)], entries: chat(1_000) }).start()).toBeUndefined();
	});

	it("does not ask while the cooldown holds", async () => {
		expect(await setup({ branch: replies(19, NOW - TIDY_COLD_MS - 1) }).start()).toBeUndefined();
		expect(await setup({ branch: [...replies(30, NOW - TIDY_COLD_MS - 1), askEntry(), ...replies(5, NOW - TIDY_COLD_MS - 1)] }).start()).toBeUndefined();
	});

	it("does not repeat a declined instruction for the same bulky step or the same cold growth, also after a restart", async () => {
		const step = [{ ...reply(NOW, [call("c1")]), id: "a1" }, { ...toolResult("c1", 10), id: "r1" }];
		const first = [...step, ...replies(20, NOW)];
		const bulky = await setup({ branch: first }).start();
		expect(bulky?.message.details).toEqual({ baseline: total(chat()), bulkyReplyId: "a1" });
		// The model declined; 20 calls later the same step does not earn another instruction.
		expect(await setup({ branch: [...first, askEntry(bulky?.message.details), ...replies(20, NOW)] }).start()).toBeUndefined();

		const old = NOW - TIDY_COLD_MS - 1;
		const cold = await setup({ branch: coldBranch() }).start();
		const seen = cold?.message.details.baseline;
		expect(seen).toBe(total(chat()));
		expect(await setup({ branch: [...coldBranch(), askEntry(cold?.message.details), ...replies(20, old)] }).start()).toBeUndefined();
		// New growth past the seen size asks again.
		expect(await setup({ branch: [...coldBranch(), askEntry({ baseline: (seen ?? 0) - TIDY_MIN_GROWTH }), ...replies(20, old)] }).start()).toBeDefined();
	});

	it("applies the scheduled tidy and records it with the new baseline", async () => {
		const h = setup({ branch: coldBranch() });
		await h.start();
		h.edit((t) => withoutBlock(t, "r1"));
		const out = await h.endStep();
		expect(out?.entries.map((e) => e.type)).toEqual(["context_edit", "custom", "custom"]);
		expect(out?.entries[0]?.targetId).toBe("r1");
		expect(out?.entries[1]?.customType).toBe(FREEHAND_TIDY_ENTRY);
		expect(out?.entries[2]).toMatchObject({ customType: FREEHAND_SCHEDULE_ENTRY, data: { baseline: expect.any(Number) } });
		expect(Object.keys(out?.entries[2]?.data ?? {})).toEqual(["baseline"]);
		expect(out?.entries[2]?.data.baseline).toBeLessThan(1_000);
	});

	it("applies an edit outside a scheduled tidy at once, with no waiting period", async () => {
		const h = setup({ branch: [tidyEntry, ...replies(5, NOW)] });
		expect(await h.start()).toBeUndefined();
		h.edit((t) => withoutBlock(t, "r1"));
		const out = await h.endStep();
		expect(out?.entries.some((e) => e.type === "context_edit" && e.targetId === "r1")).toBe(true);
		expect(h.files.get(FILE)).not.toContain("last edit rejected");
	});

	it("lets an unscheduled edit through once 20 calls passed since the last tidy (a tidy the user asked for)", async () => {
		const h = setup({ branch: [tidyEntry, ...replies(20, NOW)] });
		expect(await h.start()).toBeUndefined();
		h.edit((t) => withoutBlock(t, "r1"));
		expect((await h.endStep())?.entries[0]).toMatchObject({ type: "context_edit", targetId: "r1" });
	});

	it("applies an edit in the window however little it frees", async () => {
		const h = setup({ branch: coldBranch() });
		await h.start();
		h.edit((t) => withBody(t, "r1", "word ".repeat(29_000)));
		expect((await h.endStep())?.entries[0]).toMatchObject({ type: "context_edit", targetId: "r1" });
	});

	it("outside a tidy pass exports the last three steps and the newest user message readonly, and rejects edits to them", async () => {
		const h = setup({ branch: replies(20, NOW) });
		expect(await h.start()).toBeUndefined();
		const text = h.files.get(FILE) ?? "";
		for (const id of ["u0", "a2", "r2", "a3", "r3", "a4"]) expect(text).toMatch(new RegExp(`<<<entry ${id} \\S+ readonly \\(recent\\)`));
		expect(text).toMatch(/<<<entry r1 toolResult result of bash\n/);
		h.edit((t) => withBody(t, "a3", "shorter"));
		expect((await h.endStep())?.entries[0]?.content).toMatch(/entry a3 is readonly and was changed/);
	});

	it("during a tidy pass leaves only the new user message, the instruction and the previous final reply readonly", async () => {
		const h = setup({ branch: coldBranch() });
		expect(await h.start()).toBeDefined();
		const readonly = (text: string) => [...text.matchAll(/<<<entry (\S+) \S+ readonly \(recent\)/g)].map((m) => m[1]);
		expect(readonly(h.files.get(FILE) ?? "")).toEqual(["a4"]);
		// PI adds the user's message and the instruction; the next step's export protects them too.
		h.setEntries([...chat(), entry("u9", { role: "user", content: "next task" }), entry("n1", { role: "custom", customType: FREEHAND_TIDY_ASK_TYPE, content: "tidy" })]);
		await h.fire("turn_start");
		expect(readonly(h.files.get(FILE) ?? "")).toEqual(["a4", "u9", "n1"]);
		// Recent bulky work of the previous run is editable now: shortening a3 and dropping r1 applies.
		h.edit((t) => withoutBlock(withBody(t, "a3", "ran tests"), "r1"));
		const out = await h.endStep();
		expect(out?.entries.filter((e) => e.type === "context_edit").map((e) => e.targetId)).toEqual(["r1", "a3"]);
		// Once the tidy applied the window closes and the last-three-steps rule is back.
		await h.fire("turn_start");
		expect(readonly(h.files.get(FILE) ?? "")).toContain("a2");
	});

	it("derives its state from the transcript after a restart", async () => {
		const editable = total(chat());
		const old = NOW - TIDY_COLD_MS - 1;
		// Tidied recently enough that the context has not grown 20k since: no ask, even with a cold cache.
		expect(await setup({ branch: [...replies(20, old), tidyEntry, scheduleEntry(editable - 5_000), ...replies(20, old)] }).start()).toBeUndefined();
		// Same, but the baseline is from before the growth: ask.
		expect(await setup({ branch: [...replies(20, old), tidyEntry, scheduleEntry(editable - 25_000), ...replies(20, old)] }).start()).toBeDefined();
		// Growth already asked for is not asked again; an old transcript's level fields change nothing.
		const big = chat(100_000);
		expect(await setup({ branch: [askEntry({ level: 1, baseline: total(big) }), ...replies(20, NOW)], entries: big }).start()).toBeUndefined();
		// The stored tidy suppresses scheduled requests, not voluntary edits.
		const h = setup({ branch: [...replies(40, NOW), tidyEntry, ...replies(19, NOW)], entries: chat(100_000) });
		expect(await h.start()).toBeUndefined();
		h.edit((t) => withoutBlock(t, "r1"));
		expect((await h.endStep())?.entries[0]).toMatchObject({ type: "context_edit", targetId: "r1" });
	});

	it("without a transcript keeps the state in memory: a tidy starts the cooldown", async () => {
		const h = setup();
		await h.start();
		h.edit((t) => withoutBlock(t, "r1"));
		expect((await h.endStep())?.entries[0]).toMatchObject({ type: "context_edit", targetId: "r1" });
		h.setEntries(chat(100_000));
		expect(await h.start()).toBeUndefined();
		for (let i = 0; i < TIDY_COOLDOWN_CALLS; i++) await h.fire("turn_end", { message: reply(NOW).message, toolResults: [] });
		expect(await h.start()).toBeDefined();
	});
});
