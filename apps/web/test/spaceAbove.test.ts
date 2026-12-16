import { describe, expect, it } from "vitest";
import { parseFlag, spaceAbove, SPACE_ABOVE_GAP, SPACE_ABOVE_MARGIN, SPACE_ABOVE_MIN } from "../src/lib/spaceAbove.ts";

describe("spaceAbove", () => {
	it("subtracts the gap and top margin from the trigger top", () => {
		expect(spaceAbove(700, 0)).toBe(700 - SPACE_ABOVE_GAP - SPACE_ABOVE_MARGIN);
	});
	it("respects an overlaying title bar", () => {
		expect(spaceAbove(700, 44)).toBe(700 - SPACE_ABOVE_GAP - 44 - SPACE_ABOVE_MARGIN);
	});
	it("ignores a negative inset", () => {
		expect(spaceAbove(500, -10)).toBe(spaceAbove(500, 0));
	});
	it("never goes below the minimum", () => {
		expect(spaceAbove(50, 44)).toBe(SPACE_ABOVE_MIN);
	});
	it("floors fractional results", () => {
		expect(spaceAbove(400.7, 0)).toBe(Math.floor(400.7 - SPACE_ABOVE_GAP - SPACE_ABOVE_MARGIN));
	});
});

describe("parseFlag", () => {
	it("reads 1 and 0", () => {
		expect(parseFlag("1", false)).toBe(true);
		expect(parseFlag("0", true)).toBe(false);
	});
	it("falls back on missing or junk", () => {
		expect(parseFlag(null, true)).toBe(true);
		expect(parseFlag("yes", false)).toBe(false);
	});
});
