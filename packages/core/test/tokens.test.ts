import { describe, expect, it } from "vitest";
import { contextBreakdown, splitTokens } from "../src/agent/pi/tokens.ts";

const reply = (text: string, output: number) => ({ role: "assistant", content: [{ type: "text", text }], usage: { input: 0, output, cacheRead: 0, cacheWrite: 0 } });

function session(systemPrompt: string, messages: unknown[]) {
	return { systemPrompt, getActiveToolNames: () => [], getAllTools: () => [], messages } as never;
}

describe("token estimates", () => {
	it("count CJK characters one by one and the rest at 4 characters per token, as separate parts", () => {
		expect(splitTokens("你好世界")).toEqual({ fixed: 4, latin: 0 });
		expect(splitTokens("hello world!")).toEqual({ fixed: 0, latin: 3 });
		expect(splitTokens("修复 the bug")).toEqual({ fixed: 2, latin: 2 });
	});
});

describe("context breakdown", () => {
	it("counts a reply by the output the model reported, reasoning included, and estimates the rest", () => {
		const b = contextBreakdown(session("x".repeat(400), [{ role: "user", content: "y".repeat(40) }, reply("ok", 900), reply("z".repeat(80), 0)]));
		expect(b.system).toBe(100);
		expect(b.user).toBe(10);
		// 900 reported for the first reply; the second reported nothing, so its 80 characters are estimated.
		expect(b.assistant).toBe(920);
	});

	it("fits only the Latin part to the reported total; CJK text and replies keep their counts", () => {
		// system: 100 Latin tokens; user: 50 CJK characters; one reply that reported 200.
		const s = session("x".repeat(400), [{ role: "user", content: "中".repeat(50) }, reply("ok", 200)]);
		const b = contextBreakdown(s, 450);
		expect(b.assistant).toBe(200);
		expect(b.user).toBe(50);
		// 450 - 200 - 50 leaves 200 for 100 estimated Latin tokens: code-heavy text runs at 2 characters per token here.
		expect(b.system).toBe(200);
		expect(Object.values(b).reduce((a, n) => a + n, 0)).toBe(450);
	});

	it("caps the correction, so a gap that is not a tokenizer difference stays visible", () => {
		const s = session("x".repeat(400), [reply("ok", 100)]);
		expect(contextBreakdown(s, 10_000).system).toBe(300);
		expect(contextBreakdown(s, 120).system).toBe(50);
	});

	it("without a reported total gives the plain estimates", () => {
		const s = session("x".repeat(400), [{ role: "user", content: "中".repeat(50) }]);
		expect(contextBreakdown(s)).toMatchObject({ system: 100, user: 50 });
	});
});
