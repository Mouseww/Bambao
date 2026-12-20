import { mkdtemp, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { PermissionGate } from "../src/permission-gate.ts";

const cwd = process.platform === "win32" ? "C:\\work\\app" : "/work/app";
const call = (toolName: string, input: Record<string, unknown> = {}, readOnly = false) => ({ toolName, input, readOnly, cwd });

describe("PermissionGate mode whitelist", () => {
	it("does nothing without a whitelist", async () => {
		const gate = new PermissionGate();
		gate.mode = "bypassPermissions";
		expect(await gate.evaluate(call("bash", { command: "ls" }))).toBeUndefined();
		gate.modeTools = [];
		expect(await gate.evaluate(call("bash", { command: "ls" }))).toBeUndefined();
	});

	it("refuses tools outside the mode, naming the allowed ones", async () => {
		const gate = new PermissionGate();
		gate.mode = "bypassPermissions";
		gate.modeTools = ["read", "grep"];
		expect(await gate.evaluate(call("read", { path: "a.ts" }, true))).toBeUndefined();
		const refused = await gate.evaluate(call("bash", { command: "ls" }));
		expect(refused?.block).toBe(true);
		expect(refused?.reason).toContain("read, grep");
		expect(refused?.reason).toContain('"bash"');
	});

	it("applies in auto and unattended runs too, and never asks", async () => {
		const gate = new PermissionGate();
		let asked = 0;
		gate.ask = async () => {
			asked++;
			return "allow";
		};
		gate.modeTools = ["read"];
		gate.mode = "auto";
		expect((await gate.evaluate(call("write", { path: "a.ts" })))?.block).toBe(true);
		gate.unattended = "full";
		expect((await gate.evaluate(call("bash", { command: "ls" })))?.block).toBe(true);
		expect(asked).toBe(0);
	});

	it("keeps exit_plan_mode and opens MCP tools through mcp_call", async () => {
		const gate = new PermissionGate();
		gate.mode = "bypassPermissions";
		gate.modeTools = ["read", "mcp_call"];
		expect(await gate.evaluate(call("exit_plan_mode", { plan: "x" }))).toBeUndefined();
		expect(await gate.evaluate(call("mcp__github__search", {}))).toBeUndefined();
	});

	it("still lets the normal permission rules refuse an allowed tool", async () => {
		const gate = new PermissionGate();
		gate.mode = "plan";
		gate.modeTools = ["write"];
		expect((await gate.evaluate(call("write", { path: "a.ts", content: "x" })))?.block).toBe(true);
	});
});

describe("PermissionGate FreeHand context file", () => {
	const data = process.platform === "win32" ? "C:\\data" : "/data";
	const file = join(data, "runtimes", "pi", "s1", "context.md");
	const gateFor = () => {
		const gate = new PermissionGate();
		gate.contextFile = file;
		let asked = 0;
		gate.ask = async () => {
			asked++;
			return "deny";
		};
		return { gate, asked: () => asked };
	};

	it("reads, greps and edits that exact file without asking, even in plan mode", async () => {
		const { gate, asked } = gateFor();
		gate.mode = "plan";
		expect(await gate.evaluate(call("freehand_context", { operations: [] }))).toBeUndefined();
		expect(await gate.evaluate(call("read", { path: file }, true))).toBeUndefined();
		expect(await gate.evaluate(call("grep", { path: file, pattern: "x" }, true))).toBeUndefined();
		expect(await gate.evaluate(call("edit", { path: file, edits: [] }))).toBeUndefined();
		expect(asked()).toBe(0);
	});

	it("never auto-allows a whole-file write, and the mode whitelist comes first", async () => {
		const { gate, asked } = gateFor();
		expect((await gate.evaluate(call("write", { path: file, content: "x" })))?.block).toBe(true);
		expect(asked()).toBe(1);
		gate.mode = "bypassPermissions";
		gate.modeTools = ["grep"];
		const refused = await gate.evaluate(call("edit", { path: file, edits: [] }));
		expect(refused?.block).toBe(true);
		expect(refused?.reason).toContain("active mode");
	});

	it("refuses the auto-allow when a symlink or junction sits at that path", async () => {
		const dir = await mkdtemp(join(tmpdir(), "gate-ctx-"));
		const target = join(dir, "target.md");
		const link = join(dir, "context.md");
		await writeFile(target, "x");
		try {
			// Windows: a junction (needs no admin rights) to the folder; elsewhere a file symlink.
			await symlink(process.platform === "win32" ? dir : target, link, process.platform === "win32" ? "junction" : "file");
		} catch {
			return; // No link rights on this machine.
		}
		const gate = new PermissionGate();
		gate.contextFile = link;
		gate.ask = async () => "deny";
		expect((await gate.evaluate(call("edit", { path: link, edits: [] })))?.block).toBe(true);
		// A plain file at the path is still allowed.
		gate.contextFile = target;
		expect(await gate.evaluate(call("edit", { path: target, edits: [] }))).toBeUndefined();
	});

	it("matches a relative or differently cased path to the same file (case only on Windows)", async () => {
		const { gate, asked } = gateFor();
		const rel = relative(cwd, file);
		expect(await gate.evaluate(call("edit", { path: rel, edits: [] }))).toBeUndefined();
		const upper = await gate.evaluate(call("edit", { path: file.toUpperCase(), edits: [] }));
		if (process.platform === "win32") expect(upper).toBeUndefined();
		else expect(upper?.block).toBe(true);
		expect(asked()).toBe(process.platform === "win32" ? 0 : 1);
	});

	it("does not cover another session's file, a sibling file or shell commands", async () => {
		const { gate, asked } = gateFor();
		expect((await gate.evaluate(call("write", { path: join(data, "runtimes", "pi", "s2", "context.md"), content: "x" })))?.block).toBe(true);
		expect((await gate.evaluate(call("write", { path: join(data, "runtimes", "pi", "s1", "other.md"), content: "x" })))?.block).toBe(true);
		expect((await gate.evaluate(call("bash", { command: `echo x > "${file}"`, path: file })))?.block).toBe(true);
		expect(asked()).toBe(3);
	});

	it("does nothing when the session has no context file", async () => {
		const gate = new PermissionGate();
		gate.ask = async () => "deny";
		expect((await gate.evaluate(call("write", { path: file, content: "x" })))?.block).toBe(true);
	});
});
