import { describe, expect, it } from "vitest";
import { segmentClass } from "../src/lib/segmented.ts";

describe("Segmented option look", () => {
	it("keeps the disabled look when the disabled option is the selected one", () => {
		const selectedDisabled = segmentClass(true, true);
		expect(selectedDisabled).toContain("bg-ink-800");
		expect(selectedDisabled).toContain("cursor-not-allowed");
		expect(selectedDisabled).toContain("text-ink-600");
		expect(selectedDisabled).not.toContain("text-ink-100");
	});

	it("selected and plain options keep their usual look", () => {
		expect(segmentClass(true, false)).toContain("text-ink-100");
		expect(segmentClass(false, false)).toContain("hover:text-ink-200");
		expect(segmentClass(false, true)).toContain("cursor-not-allowed");
		expect(segmentClass(false, true)).not.toContain("bg-ink-800");
	});
});
