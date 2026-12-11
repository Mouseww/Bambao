import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { compactDiff, diffLines } from "../src/diff.ts";
import { listExternal, resolveExternal } from "../src/external.ts";
import type { SourceFile } from "../src/install.ts";
import { applyUpdate, backupSkill, hashDir, hashFiles, isModified, listBackups, listTrash, moveToTrash, planUpdate, purgeTrash, restoreBackup, restoreFromTrash } from "../src/lifecycle.ts";
import { parseHits } from "../src/skillssh.ts";
import { estimateTokens, skillTokens } from "../src/tokens.ts";

const dirs: string[] = [];
const tmp = () => {
	const d = mkdtempSync(join(tmpdir(), "skills-life-"));
	dirs.push(d);
	return d;
};
afterEach(() => {
	for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function skill(root: string, name: string, files: Record<string, string>): string {
	const dir = join(root, name);
	for (const [rel, text] of Object.entries(files)) {
		const f = join(dir, ...rel.split("/"));
		mkdirSync(join(f, ".."), { recursive: true });
		writeFileSync(f, text);
	}
	return dir;
}
const remote = (files: Record<string, string>): SourceFile[] => Object.entries(files).map(([path, text]) => ({ path, data: Buffer.from(text) }));
const doc = (body: string) => `---\nname: demo\ndescription: d\n---\n${body}\n`;

describe("tokens", () => {
	it("counts CJK per character and latin per four", () => {
		expect(estimateTokens("")).toBe(0);
		expect(estimateTokens("abcdefgh")).toBe(2);
		expect(estimateTokens("你好世界")).toBe(4);
	});
	it("splits description from body", () => {
		const t = skillTokens(doc("x".repeat(400)), "demo", "d");
		expect(t.bodyTokens).toBeGreaterThanOrEqual(100);
		expect(t.bodyTokens).toBeLessThanOrEqual(101);
		expect(t.descTokens).toBeLessThan(5);
	});
});

describe("diff", () => {
	it("marks added and removed lines", () => {
		const d = diffLines("a\nb\nc", "a\nc\nd");
		expect(d?.filter((l) => l.kind !== "same").map((l) => `${l.kind}:${l.text}`)).toEqual(["del:b", "add:d"]);
	});
	it("keeps only context around changes", () => {
		const a = Array.from({ length: 30 }, (_, i) => `l${i}`).join("\n");
		const lines = diffLines(a, a.replace("l15", "changed"));
		const out = compactDiff(lines ?? [], 1);
		expect(out.length).toBeLessThan(8);
	});
	it("refuses huge inputs", () => {
		expect(diffLines("x\n".repeat(2000), "y")).toBeUndefined();
	});
});

describe("modified detection", () => {
	it("is false until a file differs from the install baseline", () => {
		const dir = skill(tmp(), "demo", { "SKILL.md": doc("one") });
		const meta = { hashes: hashDir(dir) };
		expect(isModified(dir, meta)).toBe(false);
		writeFileSync(join(dir, "SKILL.md"), doc("two"));
		expect(isModified(dir, meta)).toBe(true);
		expect(isModified(dir, undefined)).toBe(false);
	});
});

describe("trash", () => {
	it("moves out, lists, restores and purges", async () => {
		const root = tmp();
		const lib = join(root, "lib");
		const trash = join(root, "trash");
		const dir = skill(lib, "demo", { "SKILL.md": doc("one") });
		const id = await moveToTrash(trash, dir, "demo", "d", { hashes: { "SKILL.md": "h" } });
		expect(existsSync(dir)).toBe(false);
		expect((await listTrash(trash)).map((t) => t.name)).toEqual(["demo"]);
		const back = await restoreFromTrash(trash, id, lib);
		expect(back.name).toBe("demo");
		expect(back.meta?.hashes?.["SKILL.md"]).toBe("h");
		expect(readFileSync(join(lib, "demo", "SKILL.md"), "utf8")).toContain("one");
		expect(await listTrash(trash)).toEqual([]);
	});
	it("will not restore over an existing skill", async () => {
		const root = tmp();
		const lib = join(root, "lib");
		const trash = join(root, "trash");
		const id = await moveToTrash(trash, skill(lib, "demo", { "SKILL.md": doc("one") }), "demo", "d", undefined);
		skill(lib, "demo", { "SKILL.md": doc("new") });
		await expect(restoreFromTrash(trash, id, lib)).rejects.toThrow("同名");
	});
	it("purges only entries older than the limit", async () => {
		const root = tmp();
		const trash = join(root, "trash");
		await moveToTrash(trash, skill(join(root, "lib"), "demo", { "SKILL.md": doc("one") }), "demo", "d", undefined);
		expect(await purgeTrash(trash, undefined, 30)).toBe(0);
		expect(await purgeTrash(trash)).toBe(1);
	});
});

describe("backup", () => {
	it("restores the newest backup and keeps the replaced copy so it can be undone", async () => {
		const root = tmp();
		const backups = join(root, "backups");
		const dir = skill(join(root, "lib"), "demo", { "SKILL.md": doc("v1") });
		await backupSkill(backups, "demo", dir);
		writeFileSync(join(dir, "SKILL.md"), doc("v2"));
		expect(await restoreBackup(backups, "demo", dir)).toBe(true);
		expect(readFileSync(join(dir, "SKILL.md"), "utf8")).toContain("v1");
		// The v2 copy is now the backup: restoring again swaps back.
		expect(await restoreBackup(backups, "demo", dir)).toBe(true);
		expect(readFileSync(join(dir, "SKILL.md"), "utf8")).toContain("v2");
	});
	it("returns false with no backup and keeps at most three", async () => {
		const root = tmp();
		const backups = join(root, "backups");
		const dir = skill(join(root, "lib"), "demo", { "SKILL.md": doc("v1") });
		expect(await restoreBackup(backups, "demo", dir)).toBe(false);
		for (let i = 0; i < 5; i++) {
			await backupSkill(backups, "demo", dir);
			await new Promise((r) => setTimeout(r, 3));
		}
		expect((await listBackups(backups, "demo")).length).toBe(3);
	});
});

describe("update", () => {
	it("reports no update when the remote still matches the install", () => {
		const dir = skill(tmp(), "demo", { "SKILL.md": doc("one") });
		const files = remote({ "SKILL.md": doc("one") });
		const plan = planUpdate(dir, hashDir(dir), files);
		expect(plan.hasUpdate).toBe(false);
		expect(plan.changes).toEqual([]);
	});
	it("lists changed, added and removed files with a diff", () => {
		const dir = skill(tmp(), "demo", { "SKILL.md": doc("one"), "old.txt": "x" });
		const base = hashDir(dir);
		const plan = planUpdate(dir, base, remote({ "SKILL.md": doc("two"), "new.txt": "y" }));
		expect(plan.hasUpdate).toBe(true);
		const by = Object.fromEntries(plan.changes.map((c) => [c.path, c.kind]));
		expect(by).toEqual({ "SKILL.md": "changed", "new.txt": "added", "old.txt": "removed" });
		expect(plan.changes.find((c) => c.path === "SKILL.md")?.diff?.some((l) => l.kind === "add")).toBe(true);
		expect(plan.conflicts).toBe(false);
	});
	it("flags a conflict when the user edited a file the update changes", () => {
		const dir = skill(tmp(), "demo", { "SKILL.md": doc("one") });
		const base = hashDir(dir);
		writeFileSync(join(dir, "SKILL.md"), doc("mine"));
		const plan = planUpdate(dir, base, remote({ "SKILL.md": doc("two") }));
		expect(plan.conflicts).toBe(true);
	});
	it("applies fully, or keeps the user's edited files", async () => {
		const dir = skill(tmp(), "demo", { "SKILL.md": doc("one"), "a.txt": "a1", "gone.txt": "g" });
		const base = hashDir(dir);
		writeFileSync(join(dir, "SKILL.md"), doc("mine"));
		const next = remote({ "SKILL.md": doc("two"), "a.txt": "a2" });
		await applyUpdate(dir, base, next, true);
		expect(readFileSync(join(dir, "SKILL.md"), "utf8")).toContain("mine");
		expect(readFileSync(join(dir, "a.txt"), "utf8")).toBe("a2");
		expect(existsSync(join(dir, "gone.txt"))).toBe(false);
		await applyUpdate(dir, base, next, false);
		expect(readFileSync(join(dir, "SKILL.md"), "utf8")).toContain("two");
		expect(hashDir(dir)).toEqual(hashFiles(next));
	});
});

describe("skills.sh and other agents' folders", () => {
	it("parses hits and drops malformed ones", () => {
		const hits = parseHits({ skills: [{ source: "anthropics/skills", skillId: "pdf", name: "pdf", installs: 5 }, { source: "../evil", skillId: "x" }, { skillId: "y" }, 3] });
		expect(hits).toEqual([{ source: "anthropics/skills", skillId: "pdf", name: "pdf", installs: 5 }]);
		expect(parseHits(null)).toEqual([]);
	});
	it("lists other agents' skills and only resolves paths inside their folders", () => {
		const home = tmp();
		skill(join(home, ".claude", "skills"), "pdf", { "SKILL.md": "---\nname: pdf\ndescription: d\n---\nbody\n" });
		const found = listExternal(new Set(["pdf"]), home);
		expect(found).toHaveLength(1);
		expect(found[0]).toMatchObject({ name: "pdf", agent: "Claude Code", installed: true });
		expect(resolveExternal(found[0]?.path ?? "", home)).toBeDefined();
		expect(resolveExternal(join(home, "elsewhere"), home)).toBeUndefined();
		expect(resolveExternal(join(home, ".claude", "skills", "..", "x"), home)).toBeUndefined();
	});
});
