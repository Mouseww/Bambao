import { mkdtemp, readFile, readdir } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ToolBus } from "@bambao/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AppError } from "@bambao/protocol";
import { callTarget, isWebMcpPath, presentedToken, WebAccess } from "../src/web-access.ts";

describe("web-mcp request helpers", () => {
	it("summarises what a call was about", () => {
		expect(callTarget({ path: "a/b.ts" })).toBe("a/b.ts");
		expect(callTarget({ command: "git   status\n-s" })).toBe("git status -s");
		expect(callTarget({ pattern: "TODO" })).toBe("TODO");
		expect(callTarget({ command: "x".repeat(500) })).toHaveLength(120);
		expect(callTarget(undefined)).toBe("");
		expect(callTarget({ path: 3 })).toBe("");
	});

	it("recognises the path and reads the token from a header or the path", () => {
		expect(isWebMcpPath("/web-mcp")).toBe(true);
		expect(isWebMcpPath("/web-mcp/abc?x=1")).toBe(true);
		expect(isWebMcpPath("/web-mcpx")).toBe(false);
		expect(isWebMcpPath("/api/web-mcp")).toBe(false);
		expect(presentedToken({ headers: { authorization: "Bearer h" }, url: "/web-mcp/p" })).toBe("h");
		expect(presentedToken({ headers: {}, url: "/web-mcp/p%2Bq?x=1" })).toBe("p+q");
		expect(presentedToken({ headers: {}, url: "/web-mcp" })).toBe("");
	});
});

describe("WebAccess over HTTP", () => {
	let dir: string;
	let work: string;
	let bus: ToolBus;
	let access: WebAccess;
	let server: Server;
	let base: string;
	let logs: string[];

	beforeEach(async () => {
		dir = await mkdtemp(join(tmpdir(), "wa-data-"));
		work = await mkdtemp(join(tmpdir(), "wa-work-"));
		logs = [];
		bus = new ToolBus();
		await bus.start();
		access = new WebAccess(join(dir, "web-access.json"), async () => bus, (m) => logs.push(m));
		server = createServer((req, res) => void access.handle(req, res).catch(() => res.destroy()));
		await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
		base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	});

	afterEach(async () => {
		access.dispose();
		await bus.stop();
		await new Promise<void>((r) => server.close(() => r()));
	});

	const call = (url: string, init: { token?: string; method?: string; body?: unknown } = {}) =>
		fetch(url, {
			method: init.method ?? "POST",
			headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...(init.token ? { authorization: `Bearer ${init.token}` } : {}) },
			body: init.body === undefined ? undefined : JSON.stringify(init.body),
		});
	const rpc = (method: string, params?: unknown) => ({ jsonrpc: "2.0", id: 1, method, params });

	it("is off by default, with a generated token", async () => {
		const status = await access.status();
		expect(status.enabled).toBe(false);
		expect(status.token.length).toBeGreaterThanOrEqual(32);
		expect((await call(`${base}/web-mcp`, { token: status.token, body: rpc("tools/list") })).status).toBe(404);
	});

	it("refuses to enable without a valid workspace", async () => {
		await expect(access.configure({ enabled: true })).rejects.toMatchObject({ code: "webAccessNoWorkspace" });
		await expect(access.configure({ enabled: true, cwd: join(work, "missing") })).rejects.toMatchObject({ code: "webAccessBadWorkspace" });
		await expect(access.configure({ enabled: true, cwd: join(work, "missing") })).rejects.toBeInstanceOf(AppError);
	});

	it("serves tools to the right token only, through a header or the path", async () => {
		const { token } = await access.configure({ enabled: true, cwd: work });

		expect((await call(`${base}/web-mcp`, { body: rpc("tools/list") })).status).toBe(401);
		expect((await call(`${base}/web-mcp`, { token: "x".repeat(43), body: rpc("tools/list") })).status).toBe(401);

		const viaHeader = await call(`${base}/web-mcp`, { token, body: rpc("tools/list") });
		expect(viaHeader.status).toBe(200);
		const names = ((await viaHeader.json()) as { result: { tools: { name: string }[] } }).result.tools.map((t) => t.name);
		expect(names).toContain("write");
		expect(names).toContain("read");

		const viaPath = await call(`${base}/web-mcp/${token}`, { body: rpc("tools/list") });
		expect(viaPath.status).toBe(200);
	});

	it("writes inside the workspace, refuses outside, and logs each call", async () => {
		const { token } = await access.configure({ enabled: true, cwd: work });
		const write = async (path: string) => ((await (await call(`${base}/web-mcp`, { token, body: rpc("tools/call", { name: "write", arguments: { path, content: "hello" } }) })).json()) as { result: { isError?: boolean } }).result;

		expect((await write("note.txt")).isError).toBeFalsy();
		expect(await readFile(join(work, "note.txt"), "utf8")).toBe("hello");

		const outside = join(dir, "escaped.txt");
		expect((await write(outside)).isError).toBe(true);
		expect(await readdir(dir)).not.toContain("escaped.txt");
		expect(logs.some((l) => l.startsWith("web-access write ok"))).toBe(true);
	});

	it("keeps the newest calls first, with the reason a call was refused", async () => {
		const { token } = await access.configure({ enabled: true, cwd: work });
		const send = (name: string, args: unknown) => call(`${base}/web-mcp`, { token, body: rpc("tools/call", { name, arguments: args }) }).then((r) => r.json());
		await send("write", { path: "a.txt", content: "x" });
		await send("write", { path: join(dir, "outside.txt"), content: "x" });

		const { recent } = await access.status();
		expect(recent).toHaveLength(2);
		expect(recent[0]).toMatchObject({ name: "write", ok: false, target: join(dir, "outside.txt") });
		expect(recent[0]?.error).toContain("工作区");
		expect(recent[1]).toMatchObject({ name: "write", ok: true, target: "a.txt" });
	});

	it("caps the list at 20 calls", async () => {
		const { token } = await access.configure({ enabled: true, cwd: work });
		for (let i = 0; i < 22; i++) await call(`${base}/web-mcp`, { token, body: rpc("tools/call", { name: "ls", arguments: { path: "." } }) }).then((r) => r.json());
		expect((await access.status()).recent).toHaveLength(20);
	});

	it("stops serving once disabled, and an old token dies on reset", async () => {
		const first = await access.configure({ enabled: true, cwd: work });
		const reset = await access.configure({ resetToken: true });
		expect(reset.token).not.toBe(first.token);
		expect((await call(`${base}/web-mcp`, { token: first.token, body: rpc("tools/list") })).status).toBe(401);
		expect((await call(`${base}/web-mcp`, { token: reset.token, body: rpc("tools/list") })).status).toBe(200);

		await access.configure({ enabled: false });
		expect((await call(`${base}/web-mcp`, { token: reset.token, body: rpc("tools/list") })).status).toBe(404);
	});

	it("keeps its settings across a restart", async () => {
		const saved = await access.configure({ enabled: true, cwd: work });
		const again = new WebAccess(join(dir, "web-access.json"), async () => bus);
		expect(await again.status()).toMatchObject({ enabled: true, cwd: work, token: saved.token });
	});
});
