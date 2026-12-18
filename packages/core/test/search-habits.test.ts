import { describe, expect, it } from "vitest";
import { SEARCH_SECTION, SEARCH_SECTION_NAME, searchHabitsExtension } from "../src/agent/pi/search-habits.ts";
import { RESERVED_SECTION_NAMES } from "../src/plugin-host.ts";

describe("search habits", () => {
	it("adds its section on before_agent_start and leaves the others alone", () => {
		let handler: ((e: unknown) => void) | undefined;
		(searchHabitsExtension() as { factory: (pi: never) => void }).factory({ on: (name: string, fn: (e: unknown) => void) => name === "before_agent_start" && (handler = fn) } as never);
		const event = { systemPromptOptions: { promptGuidelines: [], sections: { plan_mode: "x" } as Record<string, string> } };
		handler!(event);
		expect(event.systemPromptOptions.sections[SEARCH_SECTION_NAME]).toBe(SEARCH_SECTION);
		expect(event.systemPromptOptions.sections.plan_mode).toBe("x");
	});
	it("uses a section name PI does not own", () => {
		expect(RESERVED_SECTION_NAMES.has(SEARCH_SECTION_NAME)).toBe(false);
	});
	it("names the big folders and warns that monorepo packages are source", () => {
		for (const s of ["node_modules", ".git", "dist", "git grep", "batch", "monorepo"]) expect(SEARCH_SECTION).toContain(s);
	});
});
