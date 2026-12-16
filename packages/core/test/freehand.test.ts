// FreeHand context mode: the pure export / parse / diff logic, and the controller over a fake PI extension API.
import { describe, expect, it, vi } from "vitest";
import {
	blocksFromProjection,
	diffContext,
	freehandSection,
	type ParsedBlock,
	parseContextFile,
	REMOVED_RESULT_TEXT,
	renderContextFile,
	statusLine,
	workedMsFromEntries,
	type ProjectedEntryLike,
} from "../src/agent/pi/freehand.ts";
import { FREEHAND_NOTE_TYPE, FREEHAND_SECTION, FreehandController, type FreehandFs } from "../src/agent/pi/freehand-extension.ts";
import { FREEHAND_NUDGE_ENTRY } from "../src/agent/pi/freehand-nudge.ts";
import { buildTidy, FREEHAND_TIDY_ENTRY } from "../src/agent/pi/freehand-tidy.ts";
import { estimateTranscript } from "../src/agent/pi/tokens.ts";

const entry = (id: string, message: object, type = "message"): ProjectedEntryLike => ({ sourceEntry: { id, type }, messages: [message] });

const user = entry("u1", { role: "user", content: "please read the file" });
const assistant = entry("a1", {
	role: "assistant",
	content: [{ type: "thinking", thinking: "hmm" }, { type: "text", text: "Reading it." }, { type: "toolCall", id: "c1", name: "read", arguments: {} }],
});
const result = entry("r1", { role: "toolResult", toolCallId: "c1", toolName: "read", content: [{ type: "text", text: "line 1\nline 2" }] });
const toolsOnly = entry("a2", { role: "assistant", content: [{ type: "toolCall", id: "c2", name: "bash", arguments: {} }] });
const result2 = entry("r2", { role: "toolResult", toolCallId: "c2", toolName: "bash", content: [{ type: "text", text: "ok" }] });
const summary: ProjectedEntryLike = {
	sourceEntry: { id: "k1", type: "compaction" },
	messages: [{ role: "system", content: "SYSTEM PROMPT" }, { role: "compactionSummary", summary: "Earlier we fixed the build." }],
};
const CONTEXT = [summary, user, assistant, result, toolsOnly, result2];

const blocks = () => blocksFromProjection(CONTEXT);
const file = () => renderContextFile(blocks());
const parse = (text: string): ParsedBlock[] => {
	const parsed = parseContextFile(text);
	if (!parsed.ok) throw new Error(parsed.error);
	return parsed.value;
};
/** Replaces one block's body in the rendered file. */
const withBody = (text: string, id: string, body: string): string => text.replace(new RegExp(`(<<<entry ${id} [^\\n]*\\n)[\\s\\S]*?(>>>entry ${id})`), `$1${body}\n$2`);
const withoutBlock = (text: string, id: string): string => text.replace(new RegExp(`<<<entry ${id} [^\\n]*\\n[\\s\\S]*?>>>entry ${id}\\n?`), "");

describe("blocksFromProjection", () => {
	it("exports one block per entry, never the system prompt, and marks summaries readonly", () => {
		const out = blocks();
		expect(out.map((b) => [b.id, b.role, b.editable])).toEqual([
			["k1", "compactionSummary", false],
			["u1", "user", true],
			["a1", "assistant", true],
			["r1", "toolResult", true],
			["a2", "assistant", true],
			["r2", "toolResult", true],
		]);
		expect(out[0]?.text).toBe("Earlier we fixed the build.");
		expect(JSON.stringify(out)).not.toContain("SYSTEM PROMPT");
		expect(out[2]).toMatchObject({ text: "Reading it.", toolCallIds: ["c1"], note: "keeps tool calls: read" });
		expect(out[3]).toMatchObject({ toolCallId: "c1", note: "result of read" });
	});

	it("keeps shell transcripts and entries without context messages out of the editable set", () => {
		const out = blocksFromProjection([entry("b1", { role: "bashExecution", command: "ls", output: "a.txt" }), { sourceEntry: { id: "x", type: "custom" }, messages: [] }]);
		expect(out).toEqual([expect.objectContaining({ id: "b1", editable: false, text: "$ ls\na.txt" })]);
	});
});

describe("renderContextFile / parseContextFile", () => {
	it("round-trips every block, comments ignored", () => {
		expect(parse(file())).toEqual(blocks().map((b) => ({ id: b.id, role: b.role, text: b.text })));
	});

	it("escapes text lines that look like block markers", () => {
		const tricky = blocksFromProjection([entry("u9", { role: "user", content: ">>>entry u9\n<<<entry zz user\n\\>>>entry u9" })]);
		const text = renderContextFile(tricky);
		expect(parse(text)).toEqual([{ id: "u9", role: "user", text: ">>>entry u9\n<<<entry zz user\n\\>>>entry u9" }]);
	});

	it("accepts CRLF line endings", () => {
		expect(parse(file().replace(/\n/g, "\r\n"))).toHaveLength(6);
	});

	it("adds notes to the comment header", () => {
		expect(renderContextFile([], ["bad\nedit"])).toContain("# NOTE: bad edit");
	});

	it.each([
		["text outside a block", (t: string) => `${t}\nstray text\n`, /outside any block/],
		["an unclosed block", (t: string) => `${t}<<<entry u1 user\nhello\n`, /never closed/],
		["a footer naming another block", (t: string) => t.replace(">>>entry u1", ">>>entry a1"), /footer names a1/],
		["a header inside an open block", (t: string) => t.replace(">>>entry u1\n", ""), /has no ">>>entry u1" line/],
	])("rejects %s", (_name, mutate, error) => {
		const parsed = parseContextFile(mutate(file()));
		expect(parsed.ok).toBe(false);
		if (!parsed.ok) expect(parsed.error).toMatch(error);
	});
});

describe("diffContext", () => {
	const diff = (text: string) => diffContext(blocks(), parse(text));

	it("finds nothing to do in an untouched file", () => {
		expect(diff(file())).toEqual({ ok: true, value: [] });
	});

	it("replaces a user message's text", () => {
		expect(diff(withBody(file(), "u1", "read it"))).toEqual({ ok: true, value: [{ targetId: "u1", replacement: { content: "read it" } }] });
	});

	it("keeps thinking and tool calls around a new assistant text", () => {
		const result = diff(withBody(file(), "a1", "Short."));
		expect(result).toEqual({
			ok: true,
			value: [
				{
					targetId: "a1",
					replacement: { content: [{ type: "thinking", thinking: "hmm" }, { type: "text", text: "Short." }, { type: "toolCall", id: "c1", name: "read", arguments: {} }] },
				},
			],
		});
	});

	it("shortens a tool result", () => {
		expect(diff(withBody(file(), "r1", "(two lines)"))).toEqual({ ok: true, value: [{ targetId: "r1", replacement: { content: [{ type: "text", text: "(two lines)" }] } }] });
	});

	it("dropping an assistant message drops its tool results with it", () => {
		expect(diff(withoutBlock(file(), "a1"))).toEqual({
			ok: true,
			value: [
				{ targetId: "a1", replacement: null },
				{ targetId: "r1", replacement: null },
			],
		});
	});

	it("a dropped tool result whose call stays keeps a placeholder instead", () => {
		expect(diff(withoutBlock(file(), "r1"))).toEqual({ ok: true, value: [{ targetId: "r1", replacement: { content: [{ type: "text", text: REMOVED_RESULT_TEXT }] } }] });
	});

	it("emptying a block drops it, but an assistant turn that never had text stays untouched", () => {
		expect(diff(withBody(file(), "u1", "  "))).toEqual({ ok: true, value: [{ targetId: "u1", replacement: null }] });
		expect(diff(file().replace("keeps tool calls: bash\n", "keeps tool calls: bash\n\n"))).toEqual({ ok: true, value: [] });
	});

	it("ignores trailing whitespace changes", () => {
		expect(diff(withBody(file(), "u1", "please read the file   \n"))).toEqual({ ok: true, value: [] });
	});

	it.each([
		["an unknown id", (t: string) => `${t}\n<<<entry zz user\nnew\n>>>entry zz\n`, /unknown entry id zz/],
		["a duplicated block", (t: string) => `${t}\n<<<entry u1 user\nagain\n>>>entry u1\n`, /appears twice/],
		["a changed role", (t: string) => t.replace("<<<entry u1 user", "<<<entry u1 assistant"), /role changed/],
		["an edited readonly block", (t: string) => withBody(t, "k1", "nothing happened"), /readonly and was changed/],
		["a removed readonly block", (t: string) => withoutBlock(t, "k1"), /readonly and cannot be removed/],
	])("rejects %s", (_name, mutate, error) => {
		const result = diff(mutate(file()));
		expect(result.ok).toBe(false);
		if (!result.ok) expect(result.error).toMatch(error);
	});
});

describe("status line and prompt section", () => {
	it("shows context fill, totals, cost and elapsed time", () => {
		const line = statusLine({ contextTokens: 45_200, contextWindow: 200_000, inputTokens: 1_250_000, outputTokens: 40_100, cacheReadTokens: 900, cost: 1.234, elapsedMs: 725_000 });
		expect(line).toBe("context 45.2k / 200.0k tokens (23%) · session in 1.3M / out 40.1k / cached 900 · cost $1.23 · elapsed 12m 05s");
	});

	it("copes with an unknown window and usage", () => {
		expect(statusLine({ contextTokens: null, contextWindow: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cost: 0, elapsedMs: 0 })).toMatch(/^context \? \/ \? tokens · /);
	});

	it("names the file and carries the status", () => {
		const section = freehandSection("/data/ctx.md", "STATUS");
		expect(section).toContain("`/data/ctx.md`");
		expect(section).toContain("Status: STATUS");
		expect(section).toContain("read, edit and write tools");
		expect(section).toContain("may be held for approval");
		expect(section).not.toMatch(/—/);
	});
});

// ---------- controller ----------

type Handler = (event: any, ctx: any) => unknown;

function harness(active = true) {
	const files = new Map<string, string>();
	const fs: FreehandFs = {
		read: async (path) => {
			const text = files.get(path);
			if (text === undefined) throw new Error("ENOENT");
			return text;
		},
		write: async (path, text) => void files.set(path, text),
	};
	let clock = 1000;
	const controller = new FreehandController({ file: "/data/pi/s1/context.md", fs, now: () => clock });
	let on = active;
	controller.bind({ active: () => on, stats: () => ({ contextTokens: 1000, contextWindow: 10_000, inputTokens: 5, outputTokens: 6, cacheReadTokens: 7, cost: 0.5 }) });
	const handlers = new Map<string, Handler[]>();
	const ext = controller.extension() as { factory: (pi: unknown) => void };
	ext.factory({ on: (name: string, fn: Handler) => void handlers.set(name, [...(handlers.get(name) ?? []), fn]) });
	let entries: ProjectedEntryLike[] = CONTEXT;
	const ctx = { sessionManager: { buildSessionProjection: () => ({ entries, messages: [] }) } };
	const fire = async (name: string, event: object = {}) => {
		const out: unknown[] = [];
		for (const fn of handlers.get(name) ?? []) out.push(await fn({ type: name, ...event }, ctx));
		return out[0];
	};
	return {
		controller,
		files,
		fire,
		path: controller.file,
		setActive: (v: boolean) => void (on = v),
		setEntries: (e: ProjectedEntryLike[]) => void (entries = e),
		tick: (ms: number) => void (clock += ms),
	};
}

const startRun = async (h: ReturnType<typeof harness>) => {
	const event = { systemPromptOptions: { sections: {} as Record<string, string> } };
	await h.fire("before_agent_start", event);
	return event.systemPromptOptions.sections;
};

describe("FreehandController", () => {
	it("writes the context file and the freehand section before a run", async () => {
		const h = harness();
		const sections = await startRun(h);
		expect(h.files.get(h.path)).toBe(file());
		expect(sections[FREEHAND_SECTION]).toContain(h.path);
		expect(sections[FREEHAND_SECTION]).toContain("context 1.0k / 10.0k tokens (10%)");
	});

	it("does nothing while FreeHand is off", async () => {
		const h = harness(false);
		const sections = await startRun(h);
		expect(h.files.size).toBe(0);
		expect(sections).toEqual({});
		expect(await h.fire("session_before_compact", { reason: "threshold" })).toBeUndefined();
	});

	it("turns the model's edit into context edits at the end of a step", async () => {
		const h = harness();
		await startRun(h);
		h.files.set(h.path, withoutBlock(withBody(h.files.get(h.path) ?? "", "u1", "read it"), "a1"));
		const result = (await h.fire("turn_end", { toolResults: [{}] })) as { entries: unknown[] };
		expect(result.entries.slice(0, 3)).toEqual([
			{ type: "context_edit", targetId: "u1", replacement: { content: "read it" } },
			{ type: "context_edit", targetId: "a1", replacement: null },
			{ type: "context_edit", targetId: "r1", replacement: null },
		]);
		// The messages here carry no timestamp, so the record lists nothing but still follows the edits.
		expect(result.entries[3]).toMatchObject({ type: "custom", customType: FREEHAND_TIDY_ENTRY, data: { removed: [], rewritten: [] } });
		// The next step rewrites the file from the (now edited) context.
		await h.fire("turn_start");
		expect(h.files.get(h.path)).toBe(file());
	});

	it("records what an applied edit did: removed and rewritten messages by their original ref, sizes before and after", async () => {
		const h = harness();
		const at = (e: ProjectedEntryLike, timestamp: number): ProjectedEntryLike => ({ ...e, messages: e.messages.map((m) => ({ ...(m as object), timestamp })) });
		h.setEntries([summary, at(user, 10), at(assistant, 11), at(result, 12), at(toolsOnly, 13), at(result2, 14)]);
		await startRun(h);
		h.files.set(h.path, withoutBlock(withBody(h.files.get(h.path) ?? "", "u1", "read it"), "r1"));
		const out = (await h.fire("turn_end", { message: { role: "assistant", timestamp: 13 }, toolResults: [{ role: "toolResult", timestamp: 14 }], messageEntryId: "a2" })) as {
			entries: { type: string; customType?: string; data?: unknown }[];
		};
		expect(out.entries.map((e) => e.type)).toEqual(["context_edit", "context_edit", "custom"]);
		const tidy = out.entries[2];
		expect(tidy?.customType).toBe(FREEHAND_TIDY_ENTRY);
		// "please read the file" is 5 tokens, "read it" 2; "line 1\nline 2" is 4, the placeholder that replaces it 10.
		expect(tidy?.data).toEqual({
			id: "tidy-a2",
			anchor: { role: "toolResult", timestamp: 14 },
			at: 1000,
			removed: [{ ref: { role: "toolResult", timestamp: 12 }, excerpt: "read: line 1", tokens: 4 }],
			rewritten: [{ ref: { role: "user", timestamp: 10 }, before: "please read the file", after: "read it", tokensBefore: 5, tokensAfter: 2 }],
			contextBefore: 1000,
			contextAfter: 1003,
			rebuildTokens: expect.any(Number),
		});
	});

	it("counts the tokens a tidy re-caches: from the earliest edited entry to the end, after the edit", () => {
		const big = (id: string, ts: number, words: number): ProjectedEntryLike =>
			entry(id, { role: "toolResult", toolCallId: id, toolName: "bash", timestamp: ts, content: [{ type: "text", text: "word ".repeat(words) }] });
		const entries = [big("e1", 1, 4000), big("e2", 2, 2000), big("e3", 3, 1000)];
		const sizeOf = (e: ProjectedEntryLike) => estimateTranscript(e.messages);
		const tidy = buildTidy({ id: "t", at: 1, entries, edits: [{ targetId: "e3", replacement: null }, { targetId: "e2", replacement: null }], anchor: {}, contextTokens: null });
		const freed = sizeOf(entries[1] as ProjectedEntryLike) + sizeOf(entries[2] as ProjectedEntryLike);
		// Both edited entries are dropped, so nothing after the earliest one is left to re-cache.
		expect(tidy.rebuildTokens).toBe(0);
		expect(tidy.contextBefore - tidy.contextAfter).toBe(freed);
		const one = buildTidy({ id: "t", at: 1, entries, edits: [{ targetId: "e2", replacement: null }], anchor: {}, contextTokens: null });
		expect(one.rebuildTokens).toBe(sizeOf(entries[2] as ProjectedEntryLike));
		expect(buildTidy({ id: "t", at: 1, entries, edits: [], anchor: {}, contextTokens: null }).rebuildTokens).toBe(0);
	});

	it("reminds the model to tidy once per new 100k of prunable context and after a bulky step, as a hidden note", async () => {
		const h = harness();
		const text = (words: number) => [{ type: "text", text: "word ".repeat(words) }];
		const big = entry("e1", { role: "toolResult", toolCallId: "c9", toolName: "bash", timestamp: 5, content: text(150_000) });
		h.setEntries([...CONTEXT, big]);
		await startRun(h);
		type Out = { entries: { type: string; customType: string; content?: string; data?: unknown }[] } | undefined;
		const first = (await h.fire("turn_end", { toolResults: [{}] })) as Out;
		expect(first?.entries.map((e) => [e.type, e.customType])).toEqual([
			["custom", FREEHAND_NUDGE_ENTRY],
			["custom_message", FREEHAND_NOTE_TYPE],
		]);
		expect(first?.entries[0]?.data).toEqual({ level: 1 });
		expect(first?.entries[1]).toMatchObject({ display: false });
		expect(first?.entries[1]?.content).toMatch(/^FreeHand status: context .*Tidy now: prunable context \d+k\. Largest: e1 bash: word word/);
		expect(first?.entries[1]?.content).toContain("(recent)");
		// Same level, small step: nothing.
		expect(await h.fire("turn_end", { toolResults: [{}] })).toBeUndefined();
		// A bulky step earns one reminder, without a new level.
		const bulky = (await h.fire("turn_end", { toolResults: [{ role: "toolResult", toolCallId: "x", content: text(30_000) }] })) as Out;
		expect(bulky?.entries.map((e) => e.type)).toEqual(["custom_message"]);
		// Reading the context file itself is not bulky work.
		const read = { role: "assistant", content: [{ type: "toolCall", id: "r", name: "read", arguments: { path: h.path } }] };
		expect(await h.fire("turn_end", { message: read, toolResults: [{ role: "toolResult", toolCallId: "r", content: text(30_000) }] })).toBeUndefined();
	});

	it("after a tidy the nudge level follows the new size", async () => {
		const h = harness();
		const big = entry("e1", { role: "toolResult", toolCallId: "c9", toolName: "bash", timestamp: 5, content: [{ type: "text", text: "word ".repeat(150_000) }] });
		h.setEntries([...CONTEXT, big]);
		await startRun(h);
		await h.fire("turn_end", { toolResults: [{}] });
		h.files.set(h.path, withoutBlock(h.files.get(h.path) ?? "", "e1"));
		const out = (await h.fire("turn_end", { toolResults: [{}] })) as { entries: { type: string; customType?: string; data?: unknown }[] };
		expect(out.entries.at(-1)).toEqual({ type: "custom", customType: FREEHAND_NUDGE_ENTRY, data: { level: 0 } });
		expect(out.entries.some((e) => e.type === "custom_message")).toBe(false);
	});

	it("records nothing for a rejected edit", async () => {
		const h = harness();
		await startRun(h);
		h.files.set(h.path, withBody(h.files.get(h.path) ?? "", "k1", "summary changed"));
		const out = (await h.fire("turn_end", { toolResults: [{}] })) as { entries: { type: string; customType: string }[] };
		expect(out.entries).toEqual([expect.objectContaining({ type: "custom_message", customType: FREEHAND_NOTE_TYPE })]);
	});

	it("leaves steps without tool calls and untouched files alone", async () => {
		const h = harness();
		await startRun(h);
		expect(await h.fire("turn_end", { toolResults: [] })).toBeUndefined();
		expect(await h.fire("turn_end", { toolResults: [{}] })).toBeUndefined();
	});

	it("undoes a malformed edit: restores the file with a note and tells the model", async () => {
		const h = harness();
		await startRun(h);
		h.files.set(h.path, `${h.files.get(h.path)}\nrandom words\n`);
		const result = (await h.fire("turn_end", { toolResults: [{}] })) as { entries: { type: string; customType: string; content: string; display: boolean }[] };
		expect(result.entries).toHaveLength(1);
		expect(result.entries[0]).toMatchObject({ type: "custom_message", customType: FREEHAND_NOTE_TYPE, display: false });
		expect(result.entries[0]?.content).toMatch(/not applied \(line \d+: text outside any block\)/);
		const restored = h.files.get(h.path) ?? "";
		expect(restored).toContain("# NOTE: last edit rejected");
		expect(parse(restored)).toEqual(parse(file()));
	});

	it("rejects edits to entries that left the context and a deleted file", async () => {
		const h = harness();
		await startRun(h);
		h.files.set(h.path, withBody(h.files.get(h.path) ?? "", "u1", "changed"));
		h.setEntries(CONTEXT.filter((e) => e.sourceEntry.id !== "u1"));
		const stale = (await h.fire("turn_end", { toolResults: [{}] })) as { entries: { content: string }[] };
		expect(stale.entries[0]?.content).toMatch(/u1 is no longer in the context/);
		h.files.clear();
		const missing = (await h.fire("turn_end", { toolResults: [{}] })) as { entries: { content: string }[] };
		expect(missing.entries[0]?.content).toMatch(/missing or unreadable/);
		expect(h.files.has(h.path)).toBe(true);
	});

	it("cancels threshold compaction only, and only while FreeHand is on", async () => {
		const h = harness();
		expect(await h.fire("session_before_compact", { reason: "threshold" })).toEqual({ cancel: true });
		expect(await h.fire("session_before_compact", { reason: "overflow" })).toBeUndefined();
		expect(await h.fire("session_before_compact", { reason: "manual" })).toBeUndefined();
		h.setActive(false);
		expect(await h.fire("session_before_compact", { reason: "threshold" })).toBeUndefined();
	});

	it("counts time spent in runs only", async () => {
		const h = harness();
		await h.fire("agent_start");
		h.tick(5000);
		await h.fire("agent_settled");
		h.tick(60_000);
		expect(h.controller.elapsedMs()).toBe(5000);
		await h.fire("agent_start");
		h.tick(2000);
		expect(h.controller.elapsedMs()).toBe(7000);
		expect(h.controller.status()).toMatch(/elapsed 7s$/);
	});

	it("reads elapsed time from the transcript, so a restarted process still reports it", () => {
		const at = (s: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, s)).toISOString();
		const msg = (role: string, s: number) => ({ type: "message", timestamp: at(s), message: { role } });
		const branch = [msg("user", 0), msg("assistant", 5), msg("toolResult", 20), msg("user", 1000), msg("user", 1001), msg("assistant", 1040), { type: "custom", timestamp: at(9999) }];
		expect(workedMsFromEntries([])).toBe(0);
		expect(workedMsFromEntries(branch)).toBe(20_000 + 40_000);
		// A run in progress counts up to now, not up to its last stored entry.
		expect(workedMsFromEntries(branch, Date.UTC(2026, 0, 1, 0, 0, 1100))).toBe(20_000 + 100_000);

		const controller = new FreehandController({ file: "/data/ctx.md", fs: { read: async () => "", write: async () => undefined }, now: () => 0 });
		controller.bind({ active: () => true, stats: () => ({ contextTokens: null, contextWindow: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cost: 0 }), branch: () => branch });
		expect(controller.elapsedMs()).toBe(60_000);
		expect(controller.status()).toMatch(/elapsed 1m 00s$/);
	});
});

describe("FreehandController logging", () => {
	it("reports a failed context file write through the injected log", async () => {
		const warn = vi.fn();
		const fs: FreehandFs = {
			read: async () => "",
			write: async () => {
				throw new Error("disk full");
			},
		};
		const controller = new FreehandController({ file: "/data/ctx.md", fs, log: { warn } });
		controller.bind({ active: () => true, stats: () => ({ contextTokens: 0, contextWindow: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cost: 0 }) });
		let start: ((event: unknown, ctx: unknown) => Promise<void>) | undefined;
		(controller.extension() as { factory: (pi: unknown) => void }).factory({ on: (name: string, fn: typeof start) => void (name === "before_agent_start" && (start = fn)) });
		const ctx = { sessionManager: { buildSessionProjection: () => ({ entries: [], messages: [] }) } };
		await start?.({ systemPromptOptions: { sections: {} } }, ctx);
		expect(warn).toHaveBeenCalledWith(expect.stringContaining("disk full"));
	});
});

describe("tidy excerpts", () => {
	const call = (id: string, name: string, args: object) => entry(`a-${id}`, { role: "assistant", timestamp: 1, content: [{ type: "toolCall", id, name, arguments: args }] });
	const res = (id: string, name: string, text: string) => entry(`r-${id}`, { role: "toolResult", timestamp: 2, toolCallId: id, toolName: name, content: [{ type: "text", text }] });
	const excerpts = (entries: ProjectedEntryLike[], ids: string[]) =>
		buildTidy({ id: "t", at: 1, entries, edits: ids.map((targetId) => ({ targetId, replacement: null })), anchor: {}, contextTokens: 100 }).removed.map((r) => r.excerpt);

	it("names a result by the call it answers: a command's first line, a file's name", () => {
		const entries = [
			call("c1", "bash", { command: "npm install\nnpm test" }),
			res("c1", "bash", "added 120 packages"),
			call("c2", "read", { path: "D:\\proj\\src/App.tsx" }),
			res("c2", "read", "export const App"),
			call("c3", "write", { file_path: "vite.config.ts" }),
			res("c3", "write", "Successfully wrote 142 bytes"),
			call("c4", "grep", { pattern: "TODO" }),
			res("c4", "grep", "a.ts:1"),
		];
		expect(excerpts(entries, ["r-c1", "r-c2", "r-c3", "r-c4"])).toEqual(["bash: npm install", "read: App.tsx", "write: vite.config.ts", "grep: TODO"]);
	});

	it("keeps the first line of the result when the call has no usable target", () => {
		const entries = [call("c1", "custom", { n: 1 }), res("c1", "custom", "hello\nworld"), res("c9", "read", "orphan")];
		expect(excerpts(entries, ["r-c1", "r-c9"])).toEqual(["custom: hello", "read: orphan"]);
	});

	it("cuts a long command", () => {
		const entries = [call("c1", "shell", { cmd: `echo ${"x".repeat(100)}` }), res("c1", "shell", "")];
		const [excerpt] = excerpts(entries, ["r-c1"]);
		expect(excerpt?.length).toBeLessThanOrEqual(60);
		expect(excerpt?.startsWith("shell: echo x")).toBe(true);
	});
});
