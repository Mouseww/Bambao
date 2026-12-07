import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateRawSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { installSkillFiles } from "../src/install.ts";
import { skillFolders } from "../src/market.ts";
import { readZip } from "../src/zip.ts";

/** Minimal zip writer for tests (CRC is not checked by the reader). */
function makeZip(entries: Record<string, string>, method: 0 | 8 = 8): Buffer {
	const locals: Buffer[] = [];
	const centrals: Buffer[] = [];
	let offset = 0;
	for (const [name, text] of Object.entries(entries)) {
		const raw = Buffer.from(text);
		const data = method === 8 ? deflateRawSync(raw) : raw;
		const nameBuf = Buffer.from(name);
		const local = Buffer.alloc(30);
		local.writeUInt32LE(0x04034b50, 0);
		local.writeUInt16LE(method, 8);
		local.writeUInt32LE(data.length, 18);
		local.writeUInt32LE(raw.length, 22);
		local.writeUInt16LE(nameBuf.length, 26);
		const central = Buffer.alloc(46);
		central.writeUInt32LE(0x02014b50, 0);
		central.writeUInt16LE(method, 10);
		central.writeUInt32LE(data.length, 20);
		central.writeUInt32LE(raw.length, 24);
		central.writeUInt16LE(nameBuf.length, 28);
		central.writeUInt32LE(offset, 42);
		locals.push(local, nameBuf, data);
		centrals.push(central, nameBuf);
		offset += 30 + nameBuf.length + data.length;
	}
	const cd = Buffer.concat(centrals);
	const end = Buffer.alloc(22);
	end.writeUInt32LE(0x06054b50, 0);
	end.writeUInt16LE(Object.keys(entries).length, 10);
	end.writeUInt32LE(cd.length, 12);
	end.writeUInt32LE(offset, 16);
	return Buffer.concat([...locals, cd, end]);
}

const doc = (name: string) => `---\nname: ${name}\ndescription: "does ${name}"\n---\n\n# ${name}\n`;
const dirs: string[] = [];
const tmp = () => {
	const d = mkdtempSync(join(tmpdir(), "skills-install-"));
	dirs.push(d);
	return d;
};
afterEach(() => {
	for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const opts = (library: string, extra: Partial<Parameters<typeof installSkillFiles>[1]> = {}) => ({ library, reserved: new Set(["bambao"]), overwrite: false, fallbackName: "pack", ...extra });

describe("zip reader", () => {
	it("reads deflated and stored entries and skips macOS junk", () => {
		for (const method of [0, 8] as const) {
			const files = readZip(makeZip({ "a/SKILL.md": doc("a"), "a/ref/x.txt": "x", "__MACOSX/a/._x": "junk" }, method));
			expect(files.map((f) => f.path).sort()).toEqual(["a/SKILL.md", "a/ref/x.txt"]);
		}
	});

	it("rejects traversal and garbage", () => {
		expect(() => readZip(makeZip({ "../evil.txt": "x" }))).toThrow(/不安全/);
		expect(() => readZip(makeZip({ "/abs.txt": "x" }))).toThrow(/不安全/);
		expect(() => readZip(Buffer.from("not a zip at all, definitely"))).toThrow(/zip/);
	});
});

describe("installSkillFiles", () => {
	it("installs several skills from one archive, keeping their folders", async () => {
		const library = tmp();
		const files = readZip(makeZip({ "pack/one/SKILL.md": doc("one"), "pack/one/scripts/run.sh": "echo", "pack/two/SKILL.md": doc("two") }));
		const res = await installSkillFiles(files, opts(library));
		expect(res.installed.sort()).toEqual(["one", "two"]);
		expect(readFileSync(join(library, "one", "scripts", "run.sh"), "utf8")).toBe("echo");
		expect(existsSync(join(library, "one.installing"))).toBe(false);
	});

	it("accepts a skill at the archive root, named by its frontmatter", async () => {
		const library = tmp();
		const res = await installSkillFiles(readZip(makeZip({ "SKILL.md": doc("rooted") })), opts(library));
		expect(res.installed).toEqual(["rooted"]);
	});

	it("skips existing, reserved and invalid skills, and overwrites on request", async () => {
		const library = tmp();
		const files = readZip(makeZip({ "a/SKILL.md": doc("a"), "b/SKILL.md": doc("bambao"), "c/SKILL.md": "# no frontmatter" }));
		await installSkillFiles(files.filter((f) => f.path.startsWith("a/")), opts(library));
		const res = await installSkillFiles(files, opts(library));
		expect(res.installed).toEqual([]);
		expect(res.skipped.map((s) => s.reason)).toEqual(expect.arrayContaining(["已存在", "与内置技能同名"]));
		expect(res.skipped).toHaveLength(3);
		expect((await installSkillFiles(files, opts(library, { overwrite: true }))).installed).toEqual(["a"]);
	});

	it("fails when the archive has no SKILL.md", async () => {
		await expect(installSkillFiles(readZip(makeZip({ "readme.md": "hi" })), opts(tmp()))).rejects.toThrow(/SKILL\.md/);
	});
});

describe("market tree", () => {
	it("finds outermost skill folders only", () => {
		const blob = (path: string) => ({ path, type: "blob" });
		expect(skillFolders([blob("skills/a/SKILL.md"), blob("skills/a/sub/SKILL.md"), blob("skills/b/SKILL.md"), blob("SKILL.md"), blob("README.md")])).toEqual([]);
		expect(skillFolders([blob("skills/a/SKILL.md"), blob("skills/a/sub/SKILL.md"), blob("skills/b/SKILL.md")])).toEqual(["skills/a", "skills/b"]);
	});
});
