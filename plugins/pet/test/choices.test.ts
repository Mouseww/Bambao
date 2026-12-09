import { describe, expect, it } from "vitest";
import { extractChoices } from "../src/choices.ts";

describe("extractChoices", () => {
	it("pulls the offered answers out and strips the block", () => {
		const r = extractChoices('要我清理哪一项？\n<choices>["清理临时文件","先不用"]</choices>');
		expect(r.text).toBe("要我清理哪一项？");
		expect(r.choices).toEqual(["清理临时文件", "先不用"]);
	});

	it("hides a block that is still streaming in", () => {
		const r = extractChoices('要我继续吗？\n<choices>["继续"');
		expect(r.text).toBe("要我继续吗？");
		expect(r.choices).toEqual([]);
	});

	it("treats a malformed block as no buttons but still strips it", () => {
		const r = extractChoices("好了。\n<choices>not json</choices>");
		expect(r.text).toBe("好了。");
		expect(r.choices).toEqual([]);
	});

	it("keeps at most four short non-empty strings", () => {
		const r = extractChoices('<choices>["a","","b",1,"c","d","e"]</choices>');
		expect(r.choices).toEqual(["a", "b", "c", "d"]);
	});

	it("leaves a plain reply alone", () => {
		expect(extractChoices("办好了。")).toEqual({ text: "办好了。", choices: [] });
	});
});
