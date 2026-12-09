import { describe, expect, it } from "vitest";
import { matchesEdited } from "../src/lib/editedPaths.ts";

describe("matchesEdited", () => {
	it("matches an absolute tool path against a repo-relative file", () => {
		expect(matchesEdited("apps/web/src/a.ts", ["D:\\projects\\X\\apps\\web\\src\\a.ts"])).toBe(true);
		expect(matchesEdited("apps/web/src/a.ts", ["/home/u/X/apps/web/src/a.ts"])).toBe(true);
	});
	it("matches a relative tool path", () => {
		expect(matchesEdited("src/a.ts", ["src/a.ts"])).toBe(true);
		expect(matchesEdited("src/a.ts", ["./src/a.ts"])).toBe(true);
	});
	it("does not match a different file that only shares the name or a suffix", () => {
		expect(matchesEdited("src/a.ts", ["lib/a.ts"])).toBe(false);
		expect(matchesEdited("a.ts", ["/x/data.ts"])).toBe(false);
		expect(matchesEdited("src/a.ts", [])).toBe(false);
	});
});
