import { describe, expect, it } from "vitest";
import { batchExtension, clipMiddle, formatBatch, pool } from "../src/agent/pi/batch.ts";

describe("pool", () => {
	it("never runs more than the limit at once and keeps result order", async () => {
		let live = 0;
		let peak = 0;
		const out = await pool([30, 10, 20, 5, 15, 1], 3, async (ms, i) => {
			live++;
			peak = Math.max(peak, live);
			await new Promise((r) => setTimeout(r, ms));
			live--;
			return i;
		});
		expect(out).toEqual([0, 1, 2, 3, 4, 5]);
		expect(peak).toBe(3);
	});
});

describe("clipMiddle / formatBatch", () => {
	it("keeps head and tail of long text", () => {
		const s = clipMiddle("a".repeat(100) + "b".repeat(100), 50);
		expect(s.startsWith("a")).toBe(true);
		expect(s.endsWith("b")).toBe(true);
		expect(s).toContain("characters cut");
	});
	it("summarises ok and failed calls", () => {
		const text = formatBatch([{ tool: "read" }, { tool: "bash" }], [
			{ tool: "read", ok: true, text: "file", ms: 100 },
			{ tool: "bash", ok: false, text: "boom", ms: 2500 },
		]);
		expect(text).toContain("2 calls, 1 ok, 1 failed.");
		expect(text).toContain("[1] read ok (0.1s)");
		expect(text).toContain("[2] bash ERROR (2.5s)");
	});
});

describe("batch tool", () => {
	function tool() {
		let def: any;
		(batchExtension() as { factory: (pi: never) => void }).factory({ registerTool: (d: unknown) => (def = d) } as never);
		return def;
	}
	const ctx = (run: (name: string, args: unknown) => Promise<{ isError: boolean; text: string }>, readOnly: string[] = []) => ({
		tools: readOnly.map((name) => ({ name, annotations: { readOnlyHint: true } })),
		executeTool: async (name: string, args: unknown) => {
			const r = await run(name, args);
			return { toolCall: {}, result: { content: [{ type: "text", text: r.text }], details: {} }, isError: r.isError, durationMs: 1 };
		},
	});

	it("runs every call through executeTool and reports each result in order", async () => {
		const seen: string[] = [];
		const res = await tool().execute("id", { calls: [{ tool: "read", args: { path: "a" } }, { tool: "bash", args: { command: "x" } }] }, undefined, undefined, ctx(async (n) => (seen.push(n), { isError: n === "bash", text: `out-${n}` })));
		expect(seen.sort()).toEqual(["bash", "read"]);
		const text = res.content[0].text as string;
		expect(text.indexOf("out-read")).toBeLessThan(text.indexOf("out-bash"));
		expect(res.details).toEqual({ calls: 2, failed: 1 });
	});

	it("refuses writes, nested batches and unknown tools without running them", async () => {
		let ran = 0;
		const res = await tool().execute("id", { calls: [{ tool: "edit" }, { tool: "batch" }, { tool: "custom" }, { tool: "lookup" }] }, undefined, undefined, ctx(async () => (ran++, { isError: false, text: "ok" }), ["lookup"]));
		expect(ran).toBe(1);
		expect(res.content[0].text).toContain("3 failed");
	});

	it("turns a thrown error into a failed call, not a failed batch", async () => {
		const res = await tool().execute("id", { calls: [{ tool: "read" }, { tool: "grep" }] }, undefined, undefined, ctx(async (n) => {
			if (n === "read") throw new Error("kaput");
			return { isError: false, text: "fine" };
		}));
		expect(res.content[0].text).toContain("kaput");
		expect(res.content[0].text).toContain("fine");
	});
});
