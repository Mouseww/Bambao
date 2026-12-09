import { describe, expect, it } from "vitest";
import { summarizeTools, toolKind } from "../src/lib/toolSummary.ts";

describe("toolKind", () => {
	it("sorts tool names into a few kinds", () => {
		expect(toolKind("Read")).toBe("read");
		expect(toolKind("edit")).toBe("edit");
		expect(toolKind("multiedit")).toBe("edit");
		expect(toolKind("write")).toBe("edit");
		expect(toolKind("grep")).toBe("search");
		expect(toolKind("web_search")).toBe("search");
		expect(toolKind("bash")).toBe("run");
		expect(toolKind("webfetch")).toBe("fetch");
		expect(toolKind("mcp__x__y")).toBe("other");
	});
});

describe("summarizeTools", () => {
	it("counts per kind in a fixed order and never lists names", () => {
		const names = [...Array(4).fill("grep"), ...Array(11).fill("read"), ...Array(21).fill("bash")];
		expect(summarizeTools(names)).toEqual({ parts: [{ kind: "search", n: 4 }, { kind: "read", n: 11 }, { kind: "run", n: 21 }], rest: 0 });
	});

	it("keeps the three biggest kinds and folds the rest into a remainder", () => {
		const names = [...Array(5).fill("read"), ...Array(4).fill("bash"), ...Array(3).fill("grep"), ...Array(2).fill("edit"), "webfetch"];
		expect(summarizeTools(names)).toEqual({ parts: [{ kind: "search", n: 3 }, { kind: "read", n: 5 }, { kind: "run", n: 4 }], rest: 3 });
	});

	it("handles an empty list", () => {
		expect(summarizeTools([])).toEqual({ parts: [], rest: 0 });
	});
});
