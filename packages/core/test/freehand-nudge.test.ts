// FreeHand tidy helpers: sizing the editable blocks, listing the largest, and measuring a step's tool output.
import { describe, expect, it } from "vitest";
import type { ProjectedEntryLike } from "../src/agent/pi/freehand.ts";
import { nudgeText, type PrunableBlock, prunableAfter, prunableBlocks, prunableTotal, stepToolTokens } from "../src/agent/pi/freehand-nudge.ts";
import { estimateTranscript } from "../src/agent/pi/tokens.ts";

const entry = (id: string, message: object, type = "message"): ProjectedEntryLike => ({ sourceEntry: { id, type }, messages: [message] });
const words = (n: number) => [{ type: "text", text: "word ".repeat(n) }];
const block = (id: string, tokens: number, recent = false, label = `bash: ${id}`): PrunableBlock => ({ id, label, tokens, recent });

describe("prunableBlocks", () => {
	it("sizes editable blocks only, labels results by their call and marks the last 20% as recent", () => {
		const entries = [
			{ sourceEntry: { id: "k1", type: "compaction" }, messages: [{ role: "compactionSummary", summary: "earlier" }] },
			entry("a1", { role: "assistant", content: [{ type: "toolCall", id: "c1", name: "read", arguments: { path: "src/index.d.ts" } }] }),
			entry("r1", { role: "toolResult", toolCallId: "c1", toolName: "read", content: words(9000) }),
			entry("u1", { role: "user", content: "now run the tests" }),
			entry("r2", { role: "toolResult", toolCallId: "c2", toolName: "bash", content: words(3000) }),
		];
		const out = prunableBlocks(entries);
		expect(out.map((b) => b.id)).toEqual(["a1", "r1", "u1", "r2"]);
		expect(out[1]).toMatchObject({ label: "read: index.d.ts", tokens: estimateTranscript(entries[2]?.messages ?? []), recent: false });
		expect(out[2]).toMatchObject({ label: "now run the tests", recent: false });
		expect(out[3]?.recent).toBe(true);
	});
});

describe("prunableBlocks with protected entries", () => {
	it("leaves out entries the caller marks readonly", () => {
		const entries = [entry("u1", { role: "user", content: "hi" }), entry("r1", { role: "toolResult", toolCallId: "c1", toolName: "bash", content: words(10) })];
		expect(prunableBlocks(entries, new Set(["r1"])).map((b) => b.id)).toEqual(["u1"]);
		expect(prunableTotal(prunableBlocks(entries))).toBe(estimateTranscript(entries.flatMap((e) => e.messages)));
	});
});

describe("nudgeText", () => {
	it("lists every block, largest first, with id, label, size and position", () => {
		const blocks = [block("e1", 1_000), block("e37", 48_000, false, "read: index.d.ts"), block("e52", 12_000, true, "bash: npx vitest run"), block("e60", 9_000, true), block("e61", 8_000, true), block("e62", 7_000, true), block("e63", 500, true, "")];
		const text = nudgeText(blocks);
		expect(text).toMatch(
			/^Editable context 86k\. Blocks by size: e37 read: index\.d\.ts 48k \(older\), e52 bash: npx vitest run 12k \(recent\), e60 bash: e60 9k \(recent\), e61 bash: e61 8k \(recent\), e62 bash: e62 7k \(recent\), e1 \S.* 1k \((recent|older)\), e63 \(no text\) 500 \(recent\)\.$/,
		);
		expect(nudgeText([block("e1", 500, true, "")])).toContain("e1 (no text) 500 (recent)");
		expect(text).not.toMatch(/\u2014/);
	});
});

describe("prunableAfter", () => {
	it("drops removed blocks and counts rewritten ones at their new size", () => {
		const blocks = [block("e1", 50_000), block("e2", 70_000), block("e3", 1_000)];
		const short = [{ type: "text", text: "ran tests, all passed" }];
		const after = prunableAfter(blocks, [{ targetId: "e1", replacement: null }, { targetId: "e2", replacement: { content: short } }]);
		expect(after).toBe(1_000 + estimateTranscript([{ role: "user", content: short }]));
	});
});

describe("stepToolTokens", () => {
	it("counts the step's tool results except those that ran on the context file", () => {
		const file = "C:\\data\\pi\\s1\\context.md";
		const message = {
			role: "assistant",
			content: [
				{ type: "toolCall", id: "a", name: "read", arguments: { path: "C:/data/pi/s1/context.md" } },
				{ type: "toolCall", id: "b", name: "bash", arguments: { command: "npm test" } },
			],
		};
		const a = { role: "toolResult", toolCallId: "a", content: words(5000) };
		const b = { role: "toolResult", toolCallId: "b", content: words(100) };
		expect(stepToolTokens(message, [a, b], file)).toBe(estimateTranscript([b]));
		expect(stepToolTokens(undefined, [a, b], file)).toBe(estimateTranscript([a, b]));
	});
});
