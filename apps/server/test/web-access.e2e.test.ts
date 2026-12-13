import { type ChildProcess, spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { Agent, request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WebSocket } from "ws";

const entry = fileURLToPath(new URL("../src/main.ts", import.meta.url));
const NO_PROXY_ENV = { HTTP_PROXY: "", HTTPS_PROXY: "", http_proxy: "", https_proxy: "", NODE_USE_ENV_PROXY: "", NO_PROXY: "*" };
const direct = new Agent({ proxyEnv: {} } as ConstructorParameters<typeof Agent>[0]);
const PORT = 17541;
let child: ChildProcess;
let work: string;

function http(path: string, opts: { method?: string; headers?: Record<string, string>; body?: unknown } = {}): Promise<{ status: number; json: any }> {
	return new Promise((resolve, reject) => {
		const req = request({ agent: direct, host: "127.0.0.1", port: PORT, path, method: opts.method ?? "GET", headers: { ...(opts.body ? { "content-type": "application/json", accept: "application/json, text/event-stream" } : {}), ...opts.headers } }, (res) => {
			let data = "";
			res.on("data", (c) => (data += c));
			res.on("end", () => resolve({ status: res.statusCode ?? 0, json: data ? JSON.parse(data) : undefined }));
		});
		req.on("error", reject);
		if (opts.body) req.write(JSON.stringify(opts.body));
		req.end();
	});
}

async function waitHealthy(): Promise<void> {
	for (let i = 0; i < 100; i++) {
		if (await http("/api/health").then((r) => r.status === 200, () => false)) return;
		await new Promise((r) => setTimeout(r, 200));
	}
	throw new Error("server did not start");
}

beforeAll(async () => {
	const home = mkdtempSync(join(tmpdir(), "wa-e2e-home-"));
	work = mkdtempSync(join(tmpdir(), "wa-e2e-work-"));
	child = spawn(process.execPath, [entry], { env: { ...process.env, ...NO_PROXY_ENV, BAMBAO_PORT: String(PORT), BAMBAO_HOME: home, BAMBAO_HOST: "127.0.0.1", BAMBAO_TOKEN: "" }, stdio: "ignore" });
	await waitHealthy();
}, 60_000);

afterAll(() => {
	child?.kill();
});

/** One RPC over the WebSocket, the way the settings page makes it. */
function wsRpc(method: string, params: unknown = {}): Promise<{ ok: boolean; data?: any; error?: string }> {
	return new Promise((resolve, reject) => {
		const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`, { agent: direct });
		const id = `t${Math.random().toString(36).slice(2)}`;
		const timer = setTimeout(() => reject(new Error("rpc timeout")), 8000);
		ws.on("error", reject);
		ws.on("message", (raw) => {
			const f = JSON.parse(raw.toString()) as { type: string; id?: string; ok: boolean; data?: unknown; error?: string };
			if (f.type === "hello") ws.send(JSON.stringify({ type: "rpc", id, method, params }));
			if (f.type === "response" && f.id === id) {
				clearTimeout(timer);
				ws.close();
				resolve(f);
			}
		});
	});
}

describe("web access settings over the WebSocket", () => {
	it("reads and changes the state the way the settings page does, and lists the calls made", async () => {
		const first = await wsRpc("webAccess.get");
		expect(first.ok).toBe(true);
		expect(first.data).toMatchObject({ path: "/web-mcp", recent: [] });
		const token = first.data.token as string;

		const bad = await wsRpc("webAccess.set", { enabled: true, cwd: join(work, "missing") });
		expect(bad.ok).toBe(false);

		const on = await wsRpc("webAccess.set", { enabled: true, cwd: work });
		expect(on.data).toMatchObject({ enabled: true, cwd: work, token });

		const call = await http(`/web-mcp/${token}`, { method: "POST", body: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "ls", arguments: { path: "." } } } });
		expect(call.status).toBe(200);
		const after = await wsRpc("webAccess.get");
		expect(after.data.recent[0]).toMatchObject({ name: "ls", ok: true, target: "." });

		const reset = await wsRpc("webAccess.set", { resetToken: true });
		expect(reset.data.token).not.toBe(token);
		expect((await http(`/web-mcp/${token}`, { method: "POST", body: { jsonrpc: "2.0", id: 1, method: "tools/list" } })).status).toBe(401);

		await wsRpc("webAccess.set", { enabled: false });
	}, 60_000);
});

describe("web access behind a tunnel (a reverse proxy in front of the main port)", () => {
	// Cloudflare's temporary address and the Bambao fixed address (frp) both deliver a request this way: the tunnel's host in
	// Host, and forwarding headers added by the proxy. The tunnel only starts once a login password exists.
	const TUNNEL_HOST = "calm-river.example.com";
	const viaTunnel = (path: string, host: string, body?: unknown) =>
		http(path, { method: body ? "POST" : "GET", headers: { host, "x-forwarded-for": "203.0.113.7", "x-forwarded-proto": "https" }, body });

	it("reaches /web-mcp on the tunnel's host with the token, and nowhere else", async () => {
		expect((await wsRpc("network.set", { password: "correct horse battery", allowedHosts: [TUNNEL_HOST] })).ok).toBe(true);
		const { data } = await wsRpc("webAccess.set", { enabled: true, cwd: work });
		const token = data.token as string;
		const list = { jsonrpc: "2.0", id: 1, method: "tools/list" };

		expect((await viaTunnel(`/web-mcp/${token}/mcp`, TUNNEL_HOST, list)).status).toBe(200);
		expect((await viaTunnel("/web-mcp/not-the-token/mcp", TUNNEL_HOST, list)).status).toBe(401);
		// A host the server was not told about is refused before the token is even looked at.
		expect((await viaTunnel(`/web-mcp/${token}/mcp`, "evil.example.org", list)).status).toBe(403);
		// The web page's token does not unlock the rest of the app through the tunnel.
		expect((await viaTunnel("/api/web-access", TUNNEL_HOST)).status).toBe(401);
		await wsRpc("webAccess.set", { enabled: false });
	}, 60_000);
});

describe("web access through the real server", () => {
	const rpc = (method: string, params?: unknown) => ({ jsonrpc: "2.0", id: 1, method, params });

	it("is disabled until configured, then drives the workspace with the issued token", async () => {
		const off = await http("/api/web-access");
		expect(off.status).toBe(200);
		expect(off.json).toMatchObject({ enabled: false, path: "/web-mcp" });
		const token = off.json.token as string;
		expect((await http("/web-mcp", { method: "POST", headers: { authorization: `Bearer ${token}` }, body: rpc("tools/list") })).status).toBe(404);

		const bad = await http("/api/web-access", { method: "POST", body: { enabled: true, cwd: join(work, "missing") } });
		expect(bad.status).toBe(400);

		const on = await http("/api/web-access", { method: "POST", body: { enabled: true, cwd: work } });
		expect(on.json).toMatchObject({ enabled: true, cwd: work, token });

		expect((await http("/web-mcp", { method: "POST", body: rpc("tools/list") })).status).toBe(401);
		const call = await http(`/web-mcp/${token}`, { method: "POST", body: rpc("tools/call", { name: "write", arguments: { path: "from-web.txt", content: "hi from the web" } }) });
		expect(call.status).toBe(200);
		expect(call.json.result.isError).toBeFalsy();
		expect(await readFile(join(work, "from-web.txt"), "utf8")).toBe("hi from the web");

		// ChatGPT's connector is given only a URL (no Bearer option) and may end it with /mcp.
		const init = await http(`/web-mcp/${token}/mcp`, { method: "POST", body: rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "chatgpt", version: "1" } }) });
		expect(init.status).toBe(200);
		expect(init.json.result.serverInfo).toBeDefined();
		const tools = await http(`/web-mcp/${token}/mcp`, { method: "POST", body: rpc("tools/list") });
		expect(tools.json.result.tools.length).toBeGreaterThan(0);
		for (const t of tools.json.result.tools) expect(t.inputSchema?.type).toBe("object");

		// A client that opens the optional GET stream is told it is unsupported, not crashed.
		const get = await http(`/web-mcp/${token}/mcp`);
		expect([405, 404]).toContain(get.status);
	}, 60_000);
});
