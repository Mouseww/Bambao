import { describe, expect, it } from "vitest";
import type { RunningState } from "../src/components/groups/api.ts";
import { memberState } from "../src/components/groups/member-state.ts";

describe("memberState", () => {
	const running: RunningState = { botId: "a", startedAt: 0, queue: ["b"], active: [{ botId: "a", startedAt: 0 }] };

	it("tells working, queued and idle members apart", () => {
		expect(memberState("a", running)).toBe("working");
		expect(memberState("b", running)).toBe("queued");
		expect(memberState("c", running)).toBe("idle");
	});

	it("treats everyone as idle when the group is quiet", () => {
		expect(memberState("a", null)).toBe("idle");
		expect(memberState("a", undefined)).toBe("idle");
	});
});
