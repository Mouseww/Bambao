import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ToolBus } from "../src/agent/bus/tool-bus.ts";
import { insideWorkspace, openWebAccess, WEB_ACCESS_ID, webAccessGuard, webAccessTools } from "../src/agent/bus/web-access.ts";

describe("web access fence", () => {
	it("accepts paths inside the workspace and rejects the rest", () => {
		const cwd = join(tmpdir(), "ws");
		expect(insideWorkspace(cwd, "a/b.txt")).toBe(true);
		expect(insideWorkspace(cwd, join(cwd, "a.txt"))).toBe(true);
		expect(insideWorkspace(cwd, ".")).toBe(true);
		expect(insideWorkspace(cwd, "../other/a.txt")).toBe(false);
		expect(insideWorkspace(cwd, join(tmpdir(), "elsewhere", "a.txt"))).toBe(false);
	});

	it("approves everything except writes outside the workspace", async () => {
		const cwd = join(tmpdir(), "ws");
		const guard = webAccessGuard(cwd);
		const call = (name: string, args: unknown) => guard({ name, args, toolCallId: "1" });
		expect(await call("read", { path: "../outside.txt" })).toEqual({ allow: true });
		expect(await call("bash", { command: "ls" })).toEqual({ allow: true });
		expect(await call("write", { path: "a.txt", content: "x" })).toEqual({ allow: true });
		expect(await call("write", { path: "../a.txt", content: "x" })).toMatchObject({ allow: false });
		expect(await call("edit", { path: join(tmpdir(), "x.txt") })).toMatchObject({ allow: false });
		expect(await call("edit", {})).toMatchObject({ allow: false });
	});

	it("offers a read, search, edit and shell tool set", async () => {
		const names = (await webAccessTools(tmpdir(), "linux")).map((t) => t.name);
		expect(names).toEqual(["read", "ls", "find", "grep", "edit", "write", "bash"]);
		expect((await webAccessTools(tmpdir(), "win32")).map((t) => t.name).at(-1)).toBe("powershell");
	});
});

describe("web access over the bus", () => {
	const bus = new ToolBus();
	afterEach(async () => bus.stop());

	async function rpc(url: string, token: string, method: string, params?: unknown) {
		const res = await fetch(url, {
			method: "POST",
			headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` },
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
		});
		return { status: res.status, body: (await res.json()) as any };
	}

	it("lists tools and writes a file inside the workspace, but not outside", async () => {
		const cwd = await mkdtemp(join(tmpdir(), "web-access-"));
		await bus.start();
		const session = await openWebAccess(bus, cwd);
		expect(session.sessionId).toBe(WEB_ACCESS_ID);

		const list = await rpc(session.url, session.token, "tools/list");
		expect(list.body.result.tools.map((t: { name: string }) => t.name)).toContain("write");

		const ok = await rpc(session.url, session.token, "tools/call", { name: "write", arguments: { path: "hello.txt", content: "hi" } });
		expect(ok.body.result.isError).toBeFalsy();
		expect(await readFile(join(cwd, "hello.txt"), "utf8")).toBe("hi");

		const outside = join(tmpdir(), `web-access-outside-${Date.now()}.txt`);
		const denied = await rpc(session.url, session.token, "tools/call", { name: "write", arguments: { path: outside, content: "no" } });
		expect(denied.body.result.isError).toBe(true);
		await expect(readFile(outside, "utf8")).rejects.toThrow();

		const read = await rpc(session.url, session.token, "tools/call", { name: "read", arguments: { path: "hello.txt" } });
		expect(JSON.stringify(read.body.result.content)).toContain("hi");
		await writeFile(join(cwd, "keep.txt"), "x");
	});

	it("rejects a wrong token", async () => {
		await bus.start();
		const session = await openWebAccess(bus, tmpdir());
		expect((await rpc(session.url, "wrong", "tools/list")).status).toBe(401);
	});
});
