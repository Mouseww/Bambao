import { mkdtempSync, readFileSync, rmSync, existsSync, writeFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readJson, writeJsonAtomic } from "../src/fsx.ts";
import { createWork, deleteWork, getWork, listWorks, renameWork, sanitizeName, updateWork, workDir } from "../src/works.ts";

let ws: string;
beforeEach(() => {
	ws = mkdtempSync(join(tmpdir(), "studio-"));
});
afterEach(() => rmSync(ws, { recursive: true, force: true }));

describe("sanitizeName", () => {
	it("strips separators, dots and control chars", () => {
		expect(sanitizeName("a/b\\c:d")).toBe("a b c d");
		expect(sanitizeName("  ..星轨  ")).toBe("星轨");
		expect(sanitizeName("名字.")).toBe("名字");
	});
	it("rejects empty and reserved names", () => {
		expect(() => sanitizeName("")).toThrow();
		expect(() => sanitizeName("..")).toThrow();
		expect(() => sanitizeName("///")).toThrow();
		expect(() => sanitizeName("CON")).toThrow();
		expect(() => sanitizeName(12)).toThrow();
	});
	it("caps the length", () => {
		expect(sanitizeName("x".repeat(200))).toHaveLength(80);
	});
});

describe("workDir", () => {
	it("never leaves works/", () => {
		expect(workDir(ws, "../../etc").startsWith(join(ws, "works"))).toBe(true);
	});
});

describe("works", () => {
	it("creates, lists, reads", async () => {
		const w = await createWork(ws, { title: "星轨断章", genre: "科幻", kinds: ["novel", "comic", "bogus"] });
		expect(w).toMatchObject({ name: "星轨断章", genre: "科幻", kinds: ["novel", "comic"], schemaVersion: 1 });
		expect((await listWorks(ws)).map((x) => x.name)).toEqual(["星轨断章"]);
		expect((await getWork(ws, "星轨断章")).title).toBe("星轨断章");
	});
	it("refuses a duplicate name", async () => {
		await createWork(ws, { title: "a" });
		await expect(createWork(ws, { title: "a" })).rejects.toThrow("同名");
	});
	it("lists nothing when works/ does not exist", async () => {
		expect(await listWorks(ws)).toEqual([]);
	});
	it("skips a damaged work.json in the list but reports it on read", async () => {
		await createWork(ws, { title: "ok" });
		await createWork(ws, { title: "bad" });
		writeFileSync(join(ws, "works", "bad", "work.json"), "{oops");
		expect((await listWorks(ws)).map((x) => x.name)).toEqual(["ok"]);
		await expect(getWork(ws, "bad")).rejects.toThrow("损坏");
	});
	it("renames the folder and the title", async () => {
		await createWork(ws, { title: "old" });
		writeFileSync(join(ws, "works", "old", "note.txt"), "x");
		const w = await renameWork(ws, "old", "new");
		expect(w.name).toBe("new");
		expect(existsSync(join(ws, "works", "old"))).toBe(false);
		expect(readFileSync(join(ws, "works", "new", "note.txt"), "utf8")).toBe("x");
		await createWork(ws, { title: "other" });
		await expect(renameWork(ws, "new", "other")).rejects.toThrow("同名");
	});
	it("updates fields and deletes", async () => {
		await createWork(ws, { title: "a" });
		const w = await updateWork(ws, "a", { genre: "悬疑", description: "d" });
		expect(w).toMatchObject({ genre: "悬疑", description: "d" });
		await deleteWork(ws, "a");
		expect(await listWorks(ws)).toEqual([]);
		await expect(deleteWork(ws, "a")).rejects.toThrow("不存在");
	});
});

describe("atomic json", () => {
	it("round trips and leaves no temp files", async () => {
		const p = join(ws, "x", "a.json");
		await writeJsonAtomic(p, { a: 1 });
		await writeJsonAtomic(p, { a: 2 });
		expect(await readJson(p, () => null)).toEqual({ a: 2 });
		expect(readdirSync(join(ws, "x"))).toEqual(["a.json"]);
	});
	it("uses the fallback for a missing file", async () => {
		expect(await readJson(join(ws, "none.json"), () => 7)).toBe(7);
	});
});
