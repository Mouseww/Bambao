import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { listCommand, mkdirCommand, moveCommand, parseListing, q, readCommand, parseRead, removeCommand, writeCommand } from "../src/remote-fs.ts";

const sh = (script: string, input?: string) => execFileSync("bash", ["-c", script], { input, encoding: "utf8" });
/** C:\Users\x -> /c/Users/x, so Git Bash can use a Windows temp folder. */
const posix = (p: string) => p.replace(/\\/g, "/").replace(/^([A-Za-z]):/, (_m, d: string) => `/${d.toLowerCase()}`);

describe("remote fs commands", () => {
	it("quotes single quotes", () => {
		expect(q("a'b")).toBe("'a'\\''b'");
		expect(sh(`printf %s ${q("it's $HOME `x`")}`)).toBe("it's $HOME `x`");
	});

	it("refuses relative paths, the root and the home folder", () => {
		expect(() => readCommand("etc/passwd")).toThrow();
		expect(() => removeCommand("/", true)).toThrow();
		expect(() => removeCommand("//", true)).toThrow();
		expect(() => removeCommand("~", true)).toThrow();
		expect(() => moveCommand("/a", "/")).toThrow();
		expect(() => mkdirCommand("a\0b")).toThrow();
	});

	it("lists, reads, writes, moves and removes against a real shell", () => {
		const local = mkdtempSync(join(tmpdir(), "rfs-"));
		const root = posix(local);
		try {
			mkdirSync(join(local, "b dir"));
			writeFileSync(join(local, "z.txt"), "hello\n");
			writeFileSync(join(local, "it's.txt"), "x");
			let linked = true;
			try {
				symlinkSync(join(local, "b dir"), join(local, "link"));
			} catch {
				linked = false; // Windows without symlink rights
			}

			const listing = parseListing(sh(listCommand(root)));
			const names = listing.entries.map((e) => [e.name, e.dir]);
			expect(names.slice(0, 1)).toEqual([["b dir", true]]);
			expect(names).toContainEqual(["it's.txt", false]);
			expect(listing.entries.find((e) => e.name === "z.txt")?.size).toBe(6);
			if (linked) expect(listing.entries.find((e) => e.name === "link")?.link).toBe(true);

			expect(parseRead(sh(readCommand(`${root}/z.txt`))).data?.toString()).toBe("hello\n");

			sh(writeCommand(`${root}/new file.txt`, true), "你好");
			expect(readFileSync(join(local, "new file.txt"), "utf8")).toBe("你好");
			expect(() => sh(writeCommand(`${root}/new file.txt`, true), "x")).toThrow();
			sh(writeCommand(`${root}/new file.txt`, false), "changed");
			expect(readFileSync(join(local, "new file.txt"), "utf8")).toBe("changed");

			sh(mkdirCommand(`${root}/made`));
			sh(moveCommand(`${root}/z.txt`, `${root}/made/y.txt`));
			expect(() => sh(moveCommand(`${root}/it's.txt`, `${root}/made/y.txt`))).toThrow();
			sh(removeCommand(`${root}/made`, true));
			expect(parseListing(sh(listCommand(root))).entries.some((e) => e.name === "made")).toBe(false);
		} finally {
			rmSync(local, { recursive: true, force: true });
		}
	});
});
