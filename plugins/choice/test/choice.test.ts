import { describe, expect, it } from "vitest";
import { type ChoiceOutcome, formatChoiceResult, parseChoiceAnswers, parseChoiceQuestions, parseChoiceResult } from "@bambao/protocol";
import { createChoiceBox } from "../src/box.ts";

const Q = [{ question: "导出成什么格式？", options: [{ label: "Markdown" }, { label: "PDF", description: "排版固定" }] }];

describe("parseChoiceQuestions", () => {
	it("cleans questions and drops an 'other' option the model added itself", () => {
		const qs = parseChoiceQuestions({ questions: [{ question: " 用哪个？ ", header: " 范围 ", options: ["A", { label: "B" }, { label: "其他" }, { label: "Other" }, "A"] }] });
		expect(qs).toEqual([{ question: "用哪个？", header: "范围", options: [{ label: "A" }, { label: "B" }] }]);
	});

	it("refuses unusable input with a message the model can act on", () => {
		expect(() => parseChoiceQuestions({})).toThrow(/questions/);
		expect(() => parseChoiceQuestions({ questions: [{ question: "x", options: ["only one", "其他"] }] })).toThrow(/at least 2 options/);
		expect(() => parseChoiceQuestions({ questions: Array(5).fill(Q[0]) })).toThrow(/at most 4/);
		expect(() => parseChoiceQuestions({ questions: [{ question: " ", options: ["a", "b"] }] })).toThrow(/no text/);
	});
});

describe("parseChoiceAnswers", () => {
	it("needs one answer per question and treats an 'other' equal to an option as that option", () => {
		const qs = parseChoiceQuestions({ questions: Q });
		expect(parseChoiceAnswers(qs, [])).toBeUndefined();
		expect(parseChoiceAnswers(qs, [{ answer: " " }])).toBeUndefined();
		expect(parseChoiceAnswers(qs, [{ answer: "PDF", other: true }])).toEqual([{ question: "导出成什么格式？", answer: "PDF", other: false }]);
		expect(parseChoiceAnswers(qs, [{ answer: "都要", other: true }])?.[0]?.other).toBe(true);
	});
});

describe("formatChoiceResult / parseChoiceResult", () => {
	it("round-trips every outcome", () => {
		const outcomes: ChoiceOutcome[] = [
			{ kind: "answered", answers: [{ question: "范围？", answer: "当前会话", other: false }, { question: "文件名？", answer: "日期加标题", other: true }] },
			{ kind: "replied", text: "先别做导出\n看看加载为什么慢" },
			{ kind: "cancelled" },
			{ kind: "unattended" },
		];
		for (const o of outcomes) expect(parseChoiceResult(formatChoiceResult(o))).toEqual(o);
		expect(parseChoiceResult("something else")).toBeUndefined();
	});

	it("keeps an answer on one line so the result stays readable", () => {
		const text = formatChoiceResult({ kind: "answered", answers: [{ question: "Q？", answer: "a\nb", other: true }] });
		expect(text).toBe("The user answered:\n1. Q？ → (in their own words) a b");
	});
});

describe("createChoiceBox", () => {
	const box = () => {
		const published: number[] = [];
		return { published, box: createChoiceBox({ changed: (p) => published.push(p.length), now: () => 1 }) };
	};

	it("waits until the user answers, then publishes the empty list", async () => {
		const { box: b, published } = box();
		const waiting = b.ask("s1", parseChoiceQuestions({ questions: Q }));
		const [open] = b.pending();
		expect(open?.sessionId).toBe("s1");
		expect(b.answer(open!.id, { answers: [{ answer: "PDF" }] })).toEqual({ ok: true });
		expect(await waiting).toEqual({ kind: "answered", answers: [{ question: "导出成什么格式？", answer: "PDF", other: false }] });
		expect(b.pending()).toEqual([]);
		expect(published).toEqual([1, 0]);
	});

	it("takes a reply from the chat box as the answer", async () => {
		const { box: b } = box();
		const waiting = b.ask("s1", parseChoiceQuestions({ questions: Q }));
		expect(b.answer(b.pending()[0]!.id, { reply: "  先别做了  " })).toEqual({ ok: true });
		expect(await waiting).toEqual({ kind: "replied", text: "先别做了" });
	});

	it("lets only the first answer through (two devices) and rejects incomplete ones", async () => {
		const { box: b } = box();
		const waiting = b.ask("s1", parseChoiceQuestions({ questions: Q }));
		const id = b.pending()[0]!.id;
		expect(b.answer(id, { answers: [] })).toEqual({ ok: false, reason: "invalid" });
		expect(b.answer(id, { reply: "  " })).toEqual({ ok: false, reason: "invalid" });
		expect(b.answer(id, { answers: [{ answer: "Markdown" }] })).toEqual({ ok: true });
		expect(b.answer(id, { answers: [{ answer: "PDF" }] })).toEqual({ ok: false, reason: "gone" });
		expect((await waiting).kind).toBe("answered");
	});

	it("is cancelled when the run stops, and a newer question replaces the older one", async () => {
		const { box: b } = box();
		const stop = new AbortController();
		const first = b.ask("s1", parseChoiceQuestions({ questions: Q }));
		const second = b.ask("s1", parseChoiceQuestions({ questions: Q }), stop.signal);
		expect(await first).toEqual({ kind: "cancelled" });
		expect(b.pending()).toHaveLength(1);
		stop.abort();
		expect(await second).toEqual({ kind: "cancelled" });
		expect(b.pending()).toEqual([]);
	});

	it("keeps questions of different sessions apart", async () => {
		const { box: b } = box();
		void b.ask("s1", parseChoiceQuestions({ questions: Q }));
		void b.ask("s2", parseChoiceQuestions({ questions: Q }));
		expect(b.pending().map((p) => p.sessionId).sort()).toEqual(["s1", "s2"]);
	});
});
