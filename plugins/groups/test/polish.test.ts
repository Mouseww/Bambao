import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { filesWithAuthors, listFiles, snapshotDir } from "../src/files.ts";
import { blockedNotice } from "../src/room.ts";

const dirs: string[] = [];
afterEach(() => {
	for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("blockedNotice", () => {
	it("names the member's own limit when that is what refused the action", () => {
		const n = blockedNotice({ id: "a", name: "架构师", access: "edits" }, [{ tool: "bash", reason: 'needs "full"' }]);
		expect(n.text).toContain("这个成员自己的权限不够");
		expect(blockedNotice({ id: "a", name: "架构师", access: "full" }, [{ tool: "bash", reason: 'needs "full"' }]).text).toContain("群权限不够");
	});
	const bot = { id: "b1", name: "主持人" };

	it("asks for full access when a refusal says only full lifts it", () => {
		const n = blockedNotice(bot, [
			{ tool: "bash", reason: 'running commands is not covered by "edits" access: this step needs "full"' },
			{ tool: "bash", reason: 'running commands is not covered by "edits" access: this step needs "full"' },
		]);
		expect(n.blocked).toEqual({ botId: "b1", tools: ["bash"], need: "full" });
		expect(n.from).toEqual({ kind: "system" });
		expect(n.text).toContain("2 个操作");
		expect(n.text).toContain("完全访问");
	});

	it("asks for edits when only edits were refused", () => {
		const n = blockedNotice(bot, [{ tool: "write", reason: '"readonly" access does not cover edits' }]);
		expect(n.blocked?.need).toBe("edits");
		expect(n.text).toContain("可改文件");
	});
});

describe("group files", () => {
	it("lists files newest first with the member that reported changing them", async () => {
		const dir = mkdtempSync(join(tmpdir(), "grp-files-"));
		dirs.push(dir);
		mkdirSync(join(dir, "drafts"));
		mkdirSync(join(dir, ".hidden"));
		writeFileSync(join(dir, "README.md"), "hello");
		writeFileSync(join(dir, "drafts", "ch1.md"), "chapter");
		writeFileSync(join(dir, ".hidden", "x"), "x");
		utimesSync(join(dir, "drafts", "ch1.md"), new Date(1000), new Date(1000));
		utimesSync(join(dir, "README.md"), new Date(5000), new Date(5000));

		const files = await listFiles(dir);
		expect(files.map((f) => f.path).sort()).toEqual(["README.md", "drafts/ch1.md"]);

		const listed = filesWithAuthors(files, [
			{ from: { kind: "bot", botId: "writer" }, files: ["drafts/ch1.md", "README.md"] },
			{ from: { kind: "user" }, files: ["README.md"] },
			{ from: { kind: "bot", botId: "host" }, files: ["README.md"] },
		]);
		expect(listed.map((f) => [f.path, f.by])).toEqual([
			["README.md", "host"],
			["drafts/ch1.md", "writer"],
		]);
		expect(listed[0]?.size).toBe(5);
	});

	it("keeps the snapshot format the turn diff relies on", async () => {
		const dir = mkdtempSync(join(tmpdir(), "grp-snap-"));
		dirs.push(dir);
		writeFileSync(join(dir, "a.md"), "abc");
		utimesSync(join(dir, "a.md"), new Date(2000), new Date(2000));
		expect(await snapshotDir(dir)).toEqual({ "a.md": "2000:3" });
	});
});
