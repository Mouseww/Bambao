import { describe, expect, it } from "vitest";
import { buildMarks, relativeTo } from "../src/lib/folderMarks.ts";

describe("relativeTo", () => {
	it("makes an absolute path relative to the workspace with forward slashes", () => {
		expect(relativeTo("D:\\proj\\app", "D:\\proj\\app\\src\\a.ts")).toBe("src/a.ts");
		expect(relativeTo("/home/u/app", "/home/u/app/src/a.ts")).toBe("src/a.ts");
	});
	it("ignores case and trailing slashes of the root, as Windows paths do", () => {
		expect(relativeTo("d:\\Proj\\App\\", "D:\\proj\\app\\x.ts")).toBe("x.ts");
	});
	it("returns null for a path outside the root", () => {
		expect(relativeTo("/home/u/app", "/home/u/other/a.ts")).toBeNull();
		expect(relativeTo("/home/u/app", "/home/u/app2/a.ts")).toBeNull();
	});
});

describe("buildMarks", () => {
	it("keys file statuses by path and marks every parent folder as holding changes", () => {
		const m = buildMarks([
			{ path: "apps/web/src/a.ts", status: "M", added: 1, deleted: 0, binary: false },
			{ path: "docs/pet.md", status: "A", added: 3, deleted: 0, binary: false },
		]);
		expect(m.files.get("apps/web/src/a.ts")).toBe("M");
		expect([...m.dirs].sort()).toEqual(["apps", "apps/web", "apps/web/src", "docs"]);
	});
	it("is empty for no changes", () => {
		const m = buildMarks([]);
		expect(m.files.size).toBe(0);
		expect(m.dirs.size).toBe(0);
	});
});
