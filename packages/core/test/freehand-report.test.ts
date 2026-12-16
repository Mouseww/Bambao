// FreeHand report: series, savings math and the null case, built from session entries.
import type { FreehandTidy } from "@bambao/protocol";
import { describe, expect, it } from "vitest";
import { CONTEXT_MODE_ENTRY } from "../src/agent/pi/capabilities.ts";
import { statusLine, type FreehandStats } from "../src/agent/pi/freehand.ts";
import { buildFreehandReport, type ReportEntry } from "../src/agent/pi/freehand-report.ts";
import { FREEHAND_TIDY_ENTRY } from "../src/agent/pi/freehand-tidy.ts";

const STATS: FreehandStats = { contextTokens: 5000, contextWindow: 200_000, inputTokens: 1, outputTokens: 2, cacheReadTokens: 3, cost: 0.25, elapsedMs: 4000 };

const mode = (m: string): ReportEntry => ({ type: "custom", customType: CONTEXT_MODE_ENTRY, data: { mode: m } });
const user = (): ReportEntry => ({ type: "message", message: { role: "user", content: "hi", timestamp: 1 } });
const reply = (input: number, cacheRead = 0, cacheWrite = 0): ReportEntry => ({
	type: "message",
	message: { role: "assistant", content: [], usage: { input, output: 50, cacheRead, cacheWrite, totalTokens: input + cacheRead + cacheWrite + 50 }, timestamp: 2 },
});
const tidyOf = (id: string, contextBefore: number, contextAfter: number): FreehandTidy => ({
	id,
	anchor: { role: "toolResult", timestamp: 3 },
	at: 4,
	removed: [{ ref: { role: "toolResult", timestamp: 2 }, excerpt: "x", tokens: 1 }],
	rewritten: [],
	contextBefore,
	contextAfter,
});
const tidy = (id: string, before: number, after: number): ReportEntry => ({ type: "custom", customType: FREEHAND_TIDY_ENTRY, data: tidyOf(id, before, after) });

const report = (entries: ReportEntry[], inputUsdPerMillion?: number) =>
	buildFreehandReport({ entries, contextWindow: 200_000, ...(inputUsdPerMillion === undefined ? {} : { inputUsdPerMillion }), stats: STATS });

describe("buildFreehandReport", () => {
	it("is null for a chat that never ran in FreeHand", () => {
		expect(report([user(), reply(100)])).toBeNull();
		expect(report([mode("auto"), user(), reply(100)])).toBeNull();
	});

	it("reports a chat that switched FreeHand on and off again", () => {
		expect(report([mode("freehand"), mode("auto"), reply(100)])).toMatchObject({ tidies: [], series: [{ turn: 1, tokens: 100, tidied: false }], savedTokens: 0 });
	});

	it("has one point per reply with usage, counting cached input, and marks the call after a tidy", () => {
		const out = report([mode("freehand"), user(), reply(1000, 500, 100), reply(0), tidy("t1", 1600, 600), reply(300, 400), reply(800)]);
		expect(out?.series).toEqual([
			{ turn: 1, tokens: 1600, tidied: false },
			{ turn: 2, tokens: 700, tidied: true },
			{ turn: 3, tokens: 800, tidied: false },
		]);
		expect(out?.tidies.map((t) => t.id)).toEqual(["t1"]);
	});

	it("saves each tidy's freed tokens once per later model call, never negative", () => {
		const entries = [mode("freehand"), reply(1000), tidy("t1", 1000, 400), reply(500), reply(600), tidy("t2", 700, 900), reply(700), tidy("t3", 800, 300)];
		const out = report(entries);
		// t1 frees 600 for 3 later calls, t2 frees nothing (grew), t3 has no later call.
		expect(out?.savedTokens).toBe(1800);
		expect(out?.savedUsd).toBeUndefined();
	});

	it("prices the savings at the model's input price when known", () => {
		const out = report([mode("freehand"), tidy("t1", 1_000_000, 0), reply(10)], 3);
		expect(out?.savedTokens).toBe(1_000_000);
		expect(out?.savedUsd).toBeCloseTo(3);
		expect(report([mode("freehand"), tidy("t1", 10, 0), reply(10)], 0)?.savedUsd).toBeUndefined();
	});

	it("stops counting a tidy's savings at the next compaction", () => {
		const out = report([mode("freehand"), reply(1000), tidy("t1", 1000, 400), reply(500), { type: "compaction" }, reply(300), tidy("t2", 300, 200), reply(200)]);
		// t1 saves 600 on one call before the compaction; t2 saves 100 on one call.
		expect(out?.savedTokens).toBe(700);
	});

	it("prices each counted call at its own input price, falling back to the model's price", () => {
		const priced = (input: number, costInput: number): ReportEntry => ({
			type: "message",
			message: { role: "assistant", content: [], usage: { input, output: 1, cacheRead: 0, cacheWrite: 0, cost: { input: costInput } }, timestamp: 2 },
		});
		const entries = [mode("freehand"), tidy("t1", 2_000_000, 1_000_000), priced(1000, 0.002), reply(10)];
		// 1M freed tokens: $2 per million on the first call, the current $3 on the second.
		expect(report(entries, 3)?.savedUsd).toBeCloseTo(5);
		// Without a current price only the call with its own price counts.
		expect(report(entries)?.savedUsd).toBeCloseTo(2);
		expect(report([mode("freehand"), tidy("t1", 10, 0), reply(10)])?.savedUsd).toBeUndefined();
	});

	it("leaves out tidies that listed no removed or rewritten item", () => {
		const empty: ReportEntry = { type: "custom", customType: FREEHAND_TIDY_ENTRY, data: { ...tidyOf("e", 100, 0), removed: [] } };
		const out = report([mode("freehand"), empty, reply(10)]);
		expect(out?.tidies).toEqual([]);
		expect(out?.savedTokens).toBe(0);
	});

	it("carries the model's status line and window, and ignores malformed tidy entries", () => {
		const out = report([{ type: "custom", customType: FREEHAND_TIDY_ENTRY, data: { id: 1 } }, tidy("ok", 10, 5)]);
		expect(out?.tidies.map((t) => t.id)).toEqual(["ok"]);
		expect(out?.statusLine).toBe(statusLine(STATS));
		expect(out?.contextWindow).toBe(200_000);
	});
});
