import type { ChatMessage, FreehandReport, FreehandTidy, Usage } from "@bambao/protocol";
import { describe, expect, it } from "vitest";
import { blockOwners, buildMarks, byFreed, changePercent, clip, fmtChange, fmtItemK, fmtK, fmtUsd, freehandOffered, NO_MARKS, paidBack, parseToolExcerpt, placeTidies, refKey, shownItems, sparkline, storeReport, stripMarkdown, TIDY_ITEMS_SHOWN, withTidy } from "../src/lib/freehand.ts";

const user = (timestamp: number): ChatMessage => ({ role: "user", content: "hi", timestamp });
const usage: Usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
const assistant = (timestamp: number, text = "ok"): ChatMessage => ({ role: "assistant", content: [{ type: "text", text }], provider: "p", model: "m", usage, stopReason: "stop", timestamp });
const result = (timestamp: number): ChatMessage => ({ role: "toolResult", toolCallId: `c${timestamp}`, toolName: "bash", content: [], isError: false, timestamp });
const quiet = (role: string | undefined) => role === "toolResult";

function tidy(id: string, anchor: { role: string; timestamp: number }, at: number, over: Partial<FreehandTidy> = {}): FreehandTidy {
	return { id, anchor, at, removed: [], rewritten: [], contextBefore: 132_000, contextAfter: 51_000, ...over };
}

describe("freehand numbers (mockups A1, A2, C)", () => {
	it("formats headline sizes", () => {
		expect(fmtK(132_000)).toBe("132k");
		expect(fmtK(51_400)).toBe("51k");
		expect(fmtK(850)).toBe("850");
		expect(fmtK(-5)).toBe("0");
		expect(fmtK(1_200_000)).toBe("1.2M");
		expect(fmtK(2_000_000)).toBe("2M");
		expect(fmtK(999_600)).toBe("1M");
	});

	it("treats a negative net saving as not paid back yet", () => {
		expect(paidBack(0.42)).toBe(true);
		expect(paidBack(0)).toBe(true);
		expect(paidBack(-0.03)).toBe(false);
	});

	it("formats item sizes with one decimal", () => {
		expect(fmtItemK(18_000)).toBe("18.0k");
		expect(fmtItemK(400)).toBe("0.4k");
		expect(fmtItemK(2_600)).toBe("2.6k");
	});

	it("computes the change", () => {
		expect(changePercent(132_000, 51_000)).toBe(-61);
		expect(changePercent(0, 10)).toBe(0);
		expect(fmtChange(132_000, 51_000)).toBe("-61%");
		expect(fmtChange(100, 104)).toBe("+4%");
		expect(fmtChange(100, 100)).toBe("0%");
	});

	it("formats USD and clips text", () => {
		expect(fmtUsd(3.6)).toBe("$3.60");
		expect(clip("  short  ", 10)).toBe("short");
		expect(clip("abcdefghij", 5)).toBe("abcd…");
	});

	it("offers the section only to PI chats with FreeHand", () => {
		expect(freehandOffered("pi", ["auto", "freehand"])).toBe(true);
		expect(freehandOffered(undefined, ["auto", "freehand"])).toBe(true);
		expect(freehandOffered("pi", ["auto"])).toBe(false);
		expect(freehandOffered("pi", undefined)).toBe(false);
		expect(freehandOffered("claude-code", ["auto", "freehand"])).toBe(false);
	});
});

describe("freehand marks (mockup B)", () => {
	it("is the shared empty lookup without tidies", () => {
		expect(buildMarks([])).toBe(NO_MARKS);
	});

	it("collects removed and rewritten messages; removal wins and the latest rewrite wins", () => {
		const a = tidy("t1", { role: "toolResult", timestamp: 5 }, 10, {
			removed: [{ ref: { role: "toolResult", timestamp: 3 }, excerpt: "npm install", tokens: 18_000 }],
			rewritten: [
				{ ref: { role: "assistant", timestamp: 2 }, before: "old", after: "first", tokensBefore: 2600, tokensAfter: 500 },
				{ ref: { role: "assistant", timestamp: 4 }, before: "x", after: "gone later", tokensBefore: 10, tokensAfter: 5 },
			],
		});
		const b = tidy("t2", { role: "toolResult", timestamp: 5 }, 20, {
			removed: [{ ref: { role: "assistant", timestamp: 4 }, excerpt: "x", tokens: 5 }],
			rewritten: [{ ref: { role: "assistant", timestamp: 2 }, before: "first", after: "second", tokensBefore: 500, tokensAfter: 300 }],
		});
		const marks = buildMarks([b, a]);
		expect([...marks.removed].sort()).toEqual(["assistant:4", "toolResult:3"]);
		expect(marks.rewritten.get("assistant:2")).toBe("second");
		expect(marks.rewritten.has("assistant:4")).toBe(false);
		expect(marks.anchors.get("toolResult:5")?.map((t) => t.id)).toEqual(["t1", "t2"]);
	});

	it("never marks a ref without a timestamp", () => {
		const t = tidy("t", { role: "toolResult", timestamp: 0 }, 1, {
			removed: [{ ref: { role: "toolResult", timestamp: 0 }, excerpt: "x", tokens: 1 }],
			rewritten: [{ ref: { role: "assistant", timestamp: undefined as unknown as number }, before: "a", after: "b", tokensBefore: 2, tokensAfter: 1 }],
		});
		const marks = buildMarks([t]);
		expect(marks.removed.size).toBe(0);
		expect(marks.rewritten.size).toBe(0);
		expect(marks.anchors.size).toBe(0);
	});

	it("maps content blocks to their message", () => {
		const m = assistant(7);
		const owners = blockOwners([user(1), m, result(8)]);
		const block = m.role === "assistant" ? m.content[0] : undefined;
		expect(block && owners.get(block)).toBe("assistant:7");
		expect(refKey({ role: "user", timestamp: 1 })).toBe("user:1");
	});
});

describe("where tidy rows go (mockup A1)", () => {
	const messages = [user(1), assistant(2), result(3), assistant(4), result(5), assistant(6), user(7), result(8), assistant(9)];

	it("puts an anchor inside a turn on the turn's first assistant message", () => {
		const marks = buildMarks([tidy("a", { role: "toolResult", timestamp: 5 }, 1), tidy("b", { role: "assistant", timestamp: 6 }, 2)]);
		const placed = placeTidies(messages, marks.anchors, quiet);
		expect([...placed.keys()]).toEqual([1]);
		expect(placed.get(1)?.map((t) => t.id)).toEqual(["a", "b"]);
	});

	it("keeps other anchors on their own message", () => {
		const marks = buildMarks([tidy("u", { role: "user", timestamp: 7 }, 1), tidy("q", { role: "toolResult", timestamp: 8 }, 2)]);
		const placed = placeTidies(messages, marks.anchors, quiet);
		expect(placed.get(6)?.map((t) => t.id)).toEqual(["u"]);
		// A tool result after a prompt with no assistant message before it belongs to no turn.
		expect(placed.get(7)?.map((t) => t.id)).toEqual(["q"]);
	});

	it("places nothing without anchors or for unknown ones", () => {
		expect(placeTidies(messages, NO_MARKS.anchors, quiet).size).toBe(0);
		expect(placeTidies(messages, buildMarks([tidy("x", { role: "user", timestamp: 99 }, 1)]).anchors, quiet).size).toBe(0);
	});

});

describe("report state", () => {
	const report: FreehandReport = { tidies: [], series: [{ turn: 1, tokens: 10, tidied: false }], savedTokens: 5, statusLine: "s", contextWindow: 200_000 };

	it("appends a tidy, replacing one with the same id, without touching the input", () => {
		const t1 = tidy("t1", { role: "user", timestamp: 1 }, 1);
		const next = withTidy(report, t1);
		expect(next.tidies).toEqual([t1]);
		expect(report.tidies).toEqual([]);
		const again = withTidy(next, { ...t1, contextAfter: 1 });
		expect(again.tidies).toHaveLength(1);
		expect(again.tidies[0]?.contextAfter).toBe(1);
		expect(again.series).toBe(report.series);
	});

	it("stores and drops reports per session", () => {
		const all = storeReport({}, "s1", report);
		expect(all).toEqual({ s1: report });
		expect(storeReport(all, "s1", null)).toEqual({});
		expect(all).toEqual({ s1: report });
		const untouched = storeReport(all, "s2", null);
		expect(untouched).toEqual(all);
		expect(untouched).not.toBe(all);
	});
});

describe("sparkline geometry (mockup C)", () => {
	const box = { width: 100, height: 50, top: 5, bottom: 5, side: 2 };

	it("scales the largest call to the top and spreads calls across the width", () => {
		const s = sparkline(
			[
				{ turn: 1, tokens: 0, tidied: false },
				{ turn: 2, tokens: 50, tidied: true },
				{ turn: 3, tokens: 100, tidied: false },
			],
			box,
		);
		expect(s.baseline).toBe(45);
		expect(s.points.map((p) => [p.x, p.y])).toEqual([
			[2, 45],
			[50, 25],
			[98, 5],
		]);
		expect(s.points[1]?.tidied).toBe(true);
		expect(s.line).toBe("M2 45 L50 25 L98 5");
		expect(s.area).toBe("M2 45 L50 25 L98 5 L98 45 L2 45 Z");
	});

	it("centres a single call and handles an empty series", () => {
		expect(sparkline([{ turn: 1, tokens: 10, tidied: false }], box).points[0]).toEqual({ x: 50, y: 5, turn: 1, tidied: false });
		expect(sparkline([], box)).toEqual({ points: [], line: "", area: "", baseline: 45 });
	});
});

describe("parseToolExcerpt", () => {
	it("reads known tools with a target", () => {
		expect(parseToolExcerpt("bash: npm install")).toEqual({ kind: "bash", target: "npm install" });
		expect(parseToolExcerpt("shell: ls")).toEqual({ kind: "bash", target: "ls" });
		expect(parseToolExcerpt("read: App.tsx")).toEqual({ kind: "read", target: "App.tsx" });
		expect(parseToolExcerpt("write: a.ts")?.kind).toBe("write");
		expect(parseToolExcerpt("edit: a.ts")?.kind).toBe("edit");
		for (const tool of ["grep", "find", "ls"]) expect(parseToolExcerpt(`${tool}: x`)?.kind).toBe("search");
	});

	it("leaves unknown tools, bare names and plain text alone", () => {
		expect(parseToolExcerpt("custom: x")).toBeNull();
		expect(parseToolExcerpt("bash")).toBeNull();
		expect(parseToolExcerpt("bash: ")).toBeNull();
		expect(parseToolExcerpt(": x")).toBeNull();
		expect(parseToolExcerpt("Reading it: now")).toBeNull();
	});
});

describe("stripMarkdown", () => {
	it("drops code ticks, emphasis, headings, list markers and quotes", () => {
		expect(stripMarkdown("# Title\n- one `two`\n* **three** and *four*\n1. five\n> quoted")).toBe("Title one two three and four five quoted");
		expect(stripMarkdown("~~gone~~ and __bold__ and _it_")).toBe("gone and bold and it");
	});

	it("keeps link text and collapses whitespace, leaving plain text and snake_case alone", () => {
		expect(stripMarkdown("see [the docs](https://x.y/z) now")).toBe("see the docs now");
		expect(stripMarkdown("![alt](a.png)")).toBe("alt");
		expect(stripMarkdown("  a \n\n  b  ")).toBe("a b");
		expect(stripMarkdown("my_var_name and 2 * 3 * 4")).toBe("my_var_name and 2 * 3 * 4");
		expect(stripMarkdown("```ts\nconst a = 1\n```")).toBe("const a = 1");
	});
});

describe("compact tidy card (mockup freehand-tidy-compact)", () => {
	it("sorts by tokens freed, largest first, ties in original order", () => {
		const items = [{ id: "a", n: 2 }, { id: "b", n: 9 }, { id: "c", n: 2 }, { id: "d", n: 5 }];
		expect(byFreed(items, (x) => x.n).map((x) => x.id)).toEqual(["b", "d", "a", "c"]);
		expect(items.map((x) => x.id)).toEqual(["a", "b", "c", "d"]);
	});
	it("shows the first few and counts the rest", () => {
		const many = Array.from({ length: 40 }, (_, i) => i);
		expect(shownItems(many, false)).toEqual({ shown: many.slice(0, TIDY_ITEMS_SHOWN), hidden: 40 - TIDY_ITEMS_SHOWN });
		expect(shownItems(many, true)).toEqual({ shown: many, hidden: 0 });
		expect(shownItems([1, 2, 3], false)).toEqual({ shown: [1, 2, 3], hidden: 0 });
		expect(shownItems(many.slice(0, TIDY_ITEMS_SHOWN), false).hidden).toBe(0);
	});
});
