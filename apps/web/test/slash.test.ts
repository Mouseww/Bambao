import { describe, expect, it } from "vitest";
import { applySlash, slashTrigger } from "../src/lib/slash.ts";

describe("slashTrigger", () => {
	it("opens on a slash typed before text already there, when a space follows", () => {
		expect(slashTrigger("/ fix the bug", 1)).toBe("");
		expect(slashTrigger("/rev\nfix the bug", 4)).toBe("rev");
		expect(slashTrigger("/rev", 4)).toBe("rev");
	});

	it("stays shut when the slash is not first or runs into the next word", () => {
		expect(slashTrigger("see /rev", 8)).toBeUndefined();
		expect(slashTrigger("/fix", 1)).toBeUndefined();
		expect(slashTrigger("/rev fix", 8)).toBeUndefined();
		expect(slashTrigger("/rev", 0)).toBeUndefined();
	});
});

describe("applySlash", () => {
	it("replaces the typed command and keeps the rest", () => {
		expect(applySlash("/rev fix the bug", 4, "review")).toEqual({ text: "/review fix the bug", caret: 8 });
		expect(applySlash("/rev\nfix", 4, "review")).toEqual({ text: "/review \nfix", caret: 8 });
		expect(applySlash("/", 1, "compact")).toEqual({ text: "/compact ", caret: 9 });
	});
});
