import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { allowedTools } from "../src/room.ts";
import { groupProjects, pickProject, READ_LIMIT, readInProject, taskAccess } from "../src/projects.ts";
import { groupSection } from "../src/turns.ts";
import type { Bot } from "../src/types.ts";

const dirs: string[] = [];
const tmp = () => {
	const d = mkdtempSync(join(tmpdir(), "gproj-"));
	dirs.push(d);
	return d;
};
afterEach(() => {
	for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const ws = (id: string, name: string, path: string) => ({ id, name, path });

describe("project picking", () => {
	const list = [ws("1", "Prometheus", "/p/a"), ws("2", "Prometheus Docs", "/p/b"), ws("3", "Center", "/p/c")];
	it("matches by id, exact name, or a unique part of the name", () => {
		expect(pickProject(list, "3")?.name).toBe("Center");
		expect(pickProject(list, "prometheus")?.id).toBe("1");
		expect(pickProject(list, "cent")?.id).toBe("3");
		expect(pickProject(list, "prom docs")).toBeUndefined();
		expect(pickProject(list, "Prom")).toBeUndefined();
		expect(pickProject(list, "")).toBeUndefined();
	});
	it("only offers allowed projects, never the groups' own folders", () => {
		const rooms = join(tmp(), "rooms");
		const all = [...list, ws("9", "room", join(rooms, "abc"))];
		expect(groupProjects(all, ["1", "9"], rooms).map((w) => w.id)).toEqual(["1"]);
		expect(groupProjects(all, [], rooms)).toEqual([]);
		expect(groupProjects(all, undefined, rooms)).toEqual([]);
	});
});

describe("readInProject", () => {
	const make = () => {
		const root = tmp();
		mkdirSync(join(root, "src"));
		mkdirSync(join(root, "node_modules"));
		writeFileSync(join(root, "README.md"), "hello project");
		writeFileSync(join(root, "src", "a.ts"), "export const a = 1;");
		writeFileSync(join(root, ".env"), "KEY=secret");
		writeFileSync(join(root, "big.txt"), "x".repeat(READ_LIMIT + 50));
		writeFileSync(join(root, "bin.dat"), Buffer.from([1, 2, 0, 3]));
		return root;
	};
	it("lists a folder without noise or secrets, folders first", async () => {
		const r = await readInProject(make(), {});
		expect(r.ok).toBe(true);
		expect(r.text).toContain("src/");
		expect(r.text).toContain("README.md");
		expect(r.text).not.toContain("node_modules");
		expect(r.text).not.toContain(".env");
		expect(r.text.indexOf("src/")).toBeLessThan(r.text.indexOf("README.md"));
	});
	it("reads a file, and continues large ones with offset", async () => {
		const root = make();
		expect((await readInProject(root, { path: "src/a.ts" })).text).toContain("export const a = 1;");
		const first = await readInProject(root, { path: "big.txt" });
		expect(first.text).toContain(`offset=${READ_LIMIT}`);
		const next = await readInProject(root, { path: "big.txt", offset: READ_LIMIT });
		expect(next.text).not.toContain("offset=");
	});
	it("refuses paths outside the project, secrets, binaries and missing files", async () => {
		const root = make();
		expect((await readInProject(root, { path: "../" })).ok).toBe(false);
		expect((await readInProject(root, { path: "src/../../" })).ok).toBe(false);
		expect((await readInProject(root, { path: ".env" })).ok).toBe(false);
		expect((await readInProject(root, { path: "bin.dat" })).text).toContain("二进制");
		expect((await readInProject(root, { path: "nope.txt" })).ok).toBe(false);
	});
	it("refuses a symlink that leads out of the project", async () => {
		const root = make();
		const outside = tmp();
		writeFileSync(join(outside, "secret.txt"), "outside");
		try {
			symlinkSync(outside, join(root, "link"), "junction");
		} catch {
			return; // cannot create links here
		}
		expect((await readInProject(root, { path: "link/secret.txt" })).ok).toBe(false);
	});
});

describe("task access and tools", () => {
	it("never gives a task more than the group allows", () => {
		expect(taskAccess("edits", "readonly")).toBe("readonly");
		expect(taskAccess("edits", "edits")).toBe("edits");
		expect(taskAccess("edits", "full")).toBe("edits");
		expect(taskAccess(undefined, "full")).toBe("readonly");
	});
	it("opens the project tools only for groups that have projects", () => {
		expect(allowedTools({ projects: ["1"] })).toEqual(expect.arrayContaining(["project_list", "project_read", "project_task"]));
		expect(allowedTools({})).not.toContain("project_task");
		expect(allowedTools({ projects: [] })).not.toContain("project_read");
	});
	it("tells members about the projects in their persona section", () => {
		const bot: Bot = { id: "w", name: "写手", avatar: "", intro: "", persona: "写", createdAt: 0 };
		const base = { group: { name: "g", topic: "", members: ["w"], mode: "host" as const }, bot, bots: [bot], roomDir: "/r" };
		expect(groupSection({ ...base, projects: ["Center"] })).toContain("- Center");
		expect(groupSection({ ...base, projects: ["Center"] })).toContain("project_task");
		expect(groupSection(base)).not.toContain("工作区项目");
	});
});
