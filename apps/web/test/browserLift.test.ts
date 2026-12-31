import { describe, expect, it } from "vitest";
import { liftFor } from "../src/components/browser/lift.ts";

// A 700px-high canvas starting at y=56 on screen; the keyboard covers everything below y=400.
const lift = (field: [number, number, number, number], covered = 300, scale = 1) => liftFor(56, 0, scale, field, 400, covered);

describe("keeping a field above the keyboard", () => {
	it("leaves a field that is already visible alone", () => {
		expect(lift([10, 100, 300, 40])).toBe(0);
	});
	it("slides a chat box at the bottom of the page up to just above the keyboard", () => {
		// field bottom on screen: 56 + 640 + 50 = 746; must reach 400 - 12.
		expect(lift([10, 640, 300, 50])).toBe(300);
		expect(lift([10, 450, 300, 50])).toBe(56 + 500 + 12 - 400);
	});
	it("never moves further than the keyboard covers", () => {
		expect(lift([10, 640, 300, 50], 150)).toBe(150);
		expect(lift([10, 640, 300, 50], 0)).toBe(0);
	});
	it("follows the page's scale", () => {
		expect(lift([0, 300, 100, 20], 300, 0.5)).toBe(0);
		expect(lift([0, 700, 100, 40], 300, 0.5)).toBe(56 + 370 + 12 - 400);
	});
});
