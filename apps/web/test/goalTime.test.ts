import { describe, expect, it } from "vitest";
import { formatGoalElapsed } from "../src/lib/goalTime.ts";

describe("formatGoalElapsed", () => {
	it("reads like Codex's goal timer: seconds, minutes, hours and minutes, then days", () => {
		expect(formatGoalElapsed(0)).toBe("0s");
		expect(formatGoalElapsed(59_999)).toBe("59s");
		expect(formatGoalElapsed(60_000)).toBe("1m");
		expect(formatGoalElapsed(30 * 60_000)).toBe("30m");
		expect(formatGoalElapsed(90 * 60_000)).toBe("1h 30m");
		expect(formatGoalElapsed(2 * 3_600_000)).toBe("2h");
		expect(formatGoalElapsed(24 * 3_600_000 - 1)).toBe("23h 59m");
		expect(formatGoalElapsed(24 * 3_600_000)).toBe("1d 0h");
		expect(formatGoalElapsed((2 * 24 + 23) * 3_600_000 + 42 * 60_000)).toBe("2d 23h");
	});

	it("never shows a negative time", () => {
		expect(formatGoalElapsed(-5_000)).toBe("0s");
	});
});
