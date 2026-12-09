import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { grepFiles } from "../src/grep.ts";

let root: string;
beforeAll(() => {
	root = mkdtempSync(join(tmpdir(), "grep-"));
	mkdirSync(join(root, "src"));
	mkdirSync(join(root, "node_modules"));
	writeFileSync(join(root, "src", "a.ts"), "const x = 1;\nexport function alertButtons() {}\n");
	writeFileSync(join(root, "README.md"), "Alert Buttons are shown\n");
	writeFileSync(join(root, "node_modules", "skip.js"), "alertButtons");
	writeFileSync(join(root, "bin.dat"), Buffer.from([0, 1, 2, 97, 108, 101, 114, 116]));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("grepFiles", () => {
	it("finds matching lines with their line numbers, ignoring case, and skips generated folders and binaries", async () => {
		const hits = await grepFiles(root, "alertbuttons");
		expect(hits.map((h) => `${h.path}:${h.line}`)).toEqual(["src/a.ts:2"]);
		expect(hits[0]?.text).toContain("alertButtons");
	});

	it("matches a phrase with a space as typed", async () => {
		const hits = await grepFiles(root, "alert buttons");
		expect(hits.map((h) => h.path)).toEqual(["README.md"]);
	});

	it("returns nothing for an empty query and caps the number of hits", async () => {
		expect(await grepFiles(root, "  ")).toEqual([]);
		writeFileSync(join(root, "many.txt"), "hit\n".repeat(200));
		expect((await grepFiles(root, "hit", { limit: 50 })).length).toBe(50);
	});
});
