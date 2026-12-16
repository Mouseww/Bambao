import { createServer, type Server, type ServerResponse } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { connect, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_ALLOWLIST, RuleSet, builtinRules } from "../src/engine/rules.ts";
import { RestoreWindow } from "../src/engine/sliding.ts";
import { MappingStore } from "../src/engine/store.ts";
import { VeilRelay, restoreEventStream } from "../src/proxy/relay.ts";
import { formatProxyUrl, parseProxyUrl } from "../src/proxy/transport.ts";
import { VEIL_UPSTREAMS, matchVeilRoute } from "../src/proxy/veil-routes.ts";
import { relayWanted, veilPolicy } from "../src/policy.ts";
import { VEIL_UPSTREAMS as CORE_VEIL_UPSTREAMS } from "../../../packages/core/src/agent/launch-policy.ts";

describe("parseProxyUrl", () => {
	it("parses http with credentials", () => {
		const p = parseProxyUrl("http://user:pa%40ss@127.0.0.1:8080");
		expect(p).toEqual({ kind: "http", server: "127.0.0.1:8080", username: "user", password: "pa@ss" });
	});

	it("parses socks5 and defaults the port", () => {
		const p = parseProxyUrl("socks5://10.0.0.2");
		expect(p.kind).toBe("socks5");
		expect(p.server).toBe("10.0.0.2:1080");
	});

	it("treats a bare host:port as http", () => {
		expect(parseProxyUrl("127.0.0.1:7890").kind).toBe("http");
	});

	it("returns none for an empty string", () => {
		expect(parseProxyUrl("").kind).toBe("none");
	});

	it("rejects unsupported schemes", () => {
		expect(() => parseProxyUrl("ftp://x:21")).toThrow(/不支持的代理协议/);
	});

	it("round-trips and can mask the password", () => {
		const p = parseProxyUrl("socks5://u:secret@1.2.3.4:1080");
		expect(formatProxyUrl(p)).toBe("socks5://u:secret@1.2.3.4:1080");
		expect(formatProxyUrl(p, true)).toContain("••••");
	});
});

describe("restoreEventStream", () => {
	let dir: string;
	let store: MappingStore;

	beforeEach(async () => {
		dir = await mkdtemp(join(tmpdir(), "veil-sse-"));
		store = new MappingStore({ path: join(dir, "m.json"), key: KEY, ttlDays: 0 });
	});
	afterEach(async () => {
		await store.flush();
		await rm(dir, { recursive: true, force: true });
	});

	it("restores a placeholder inside an anthropic text delta", () => {
		const token = store.getOrInsert("PHONE", "13800138000");
		const window = new RestoreWindow(store);
		const event = `event: content_block_delta\ndata: ${JSON.stringify({ type: "content_block_delta", delta: { type: "text_delta", text: `call ${token}` } })}\n\n`;
		const { out } = restoreEventStream(event, window, false);
		expect(out).toContain("13800138000");
		expect(out).not.toContain("{{PHONE_");
	});

	it("restores an openai choices[0].delta.content", () => {
		const token = store.getOrInsert("PHONE", "13800138000");
		const window = new RestoreWindow(store);
		const event = `data: ${JSON.stringify({ choices: [{ delta: { content: token } }] })}\n\n`;
		const { out } = restoreEventStream(event, window, false);
		expect(out).toContain("13800138000");
	});

	it("holds a placeholder split across two events", () => {
		const token = store.getOrInsert("PHONE", "13800138000");
		const mid = Math.floor(token.length / 2);
		const window = new RestoreWindow(store);
		const first = `data: ${JSON.stringify({ choices: [{ delta: { content: token.slice(0, mid) } }] })}\n\n`;
		const second = `data: ${JSON.stringify({ choices: [{ delta: { content: token.slice(mid) } }] })}\n\n`;
		let out = restoreEventStream(first, window, false).out;
		out += restoreEventStream(second, window, false).out;
		out += window.flush();
		expect(out).toContain("13800138000");
	});

	it("passes [DONE] through untouched", () => {
		const window = new RestoreWindow(store);
		const { out } = restoreEventStream("data: [DONE]\n\n", window, false);
		expect(out.trim()).toBe("data: [DONE]");
	});

	it("leaves an unfinished event in the remainder", () => {
		const window = new RestoreWindow(store);
		const { out, rest } = restoreEventStream("data: {\"a\":1}\n\ndata: {\"b\"", window, false);
		expect(out).toContain('{"a":1}');
		expect(rest).toBe('data: {"b"');
	});
});

const KEY = Buffer.alloc(32, 7);

describe("VeilRelay", () => {
	let upstream: Server;
	let relay: VeilRelay;
	let dir: string;
	let store: MappingStore;
	let seen: { body: string; headers: Record<string, string | string[] | undefined> }[] = [];

	const startUpstream = (): Promise<number> =>
		new Promise((resolve) => {
			upstream.listen(0, "127.0.0.1", () => resolve((upstream.address() as AddressInfo).port));
		});

	beforeEach(async () => {
		dir = await mkdtemp(join(tmpdir(), "veil-relay-"));
		store = new MappingStore({ path: join(dir, "m.json"), key: KEY, ttlDays: 0 });
		seen = [];
		egress = true;
		upstream = createServer((req, res) => {
			const chunks: Buffer[] = [];
			req.on("data", (c: Buffer) => chunks.push(c));
			req.on("end", () => {
				const body = Buffer.concat(chunks).toString("utf8");
				seen.push({ body, headers: req.headers });
				const parsed = body ? (JSON.parse(body) as { echo?: string }) : {};
				res.writeHead(200, { "content-type": "application/json" });
				res.end(JSON.stringify({ ok: true, echo: parsed.echo ?? null }));
			});
		});
		const port = await startUpstream();
		relay = new VeilRelay({
			host: "127.0.0.1",
			port: 0,
			rules: () => new RuleSet({ rules: builtinRules(), allowlist: DEFAULT_ALLOWLIST }),
			store,
			proxy: () => ({ kind: "none", server: "" }),
			acceptLanguage: () => "en-US,en;q=0.9",
			regionNeutral: () => true,
			bodyLimitBytes: () => 1024 * 1024,
			routes: () => ({}),
			defaultUpstream: () => "",
			egress: () => egress,
			log: { info: () => {}, warn: () => {}, error: () => {} },
		});
		// Point the relay at the upstream by giving every request an absolute URL.
		relayPortUpstream = port;
		await relay.start();
	});

	afterEach(async () => {
		await relay.stop();
		await new Promise<void>((resolve) => upstream.close(() => resolve()));
		await store.flush();
		await rm(dir, { recursive: true, force: true });
	});

	let relayPortUpstream = 0;
	let egress = true;

	/** Raw HTTP request so the Host header and request line can be anything. */
	const rawRequest = (port: number, lines: string[]): Promise<number> =>
		new Promise((resolve, reject) => {
			const socket = connect(port, "127.0.0.1", () => socket.write(`${lines.join("\r\n")}\r\n\r\n`));
			let data = "";
			socket.on("data", (c: Buffer) => {
				data += c.toString("utf8");
				const m = /^HTTP\/1\.1 (\d{3})/.exec(data);
				if (m) {
					socket.destroy();
					resolve(Number(m[1]));
				}
			});
			socket.on("error", reject);
		});

	it("rejects a request whose Host is not this loopback listener (DNS rebinding)", async () => {
		const port = relay.status().port;
		const status = await rawRequest(port, ["POST /v1/x HTTP/1.1", "Host: evil.example:80", `x-veil-upstream: http://127.0.0.1:${relayPortUpstream}`, "Content-Length: 0", "Connection: close"]);
		expect(status).toBe(403);
		expect(seen).toHaveLength(0);
		const ok = await rawRequest(port, ["GET /v1/x HTTP/1.1", `Host: localhost:${port}`, `x-veil-upstream: http://127.0.0.1:${relayPortUpstream}`, "Connection: close"]);
		expect(ok).toBe(200);
	});

	it("refuses x-veil-upstream, absolute URLs and routes when the egress relay is off", async () => {
		egress = false;
		const port = relay.status().port;
		const viaHeader = await rawRequest(port, ["GET /v1/x HTTP/1.1", `Host: 127.0.0.1:${port}`, `x-veil-upstream: http://127.0.0.1:${relayPortUpstream}`, "Connection: close"]);
		const absolute = await rawRequest(port, [`GET http://127.0.0.1:${relayPortUpstream}/v1/x HTTP/1.1`, `Host: 127.0.0.1:${port}`, "Connection: close"]);
		expect(viaHeader).toBe(403);
		expect(absolute).toBe(403);
		expect(seen).toHaveLength(0);
	});

	it("starts listening and reports a base url", () => {
		const status = relay.status();
		expect(status.running).toBe(true);
		expect(status.baseUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
	});

	it("masks the outbound request body and restores the response", async () => {
		const status = relay.status();
		// A proxy-shaped request carries the absolute URL; the relay forwards to that host.
		const res = await fetch(`${status.baseUrl}/v1/messages`, {
			method: "POST",
			headers: { "content-type": "application/json", "x-veil-upstream": `http://127.0.0.1:${relayPortUpstream}` },
			body: JSON.stringify({ echo: "call 13800138000" }),
		});
		expect(res.status).toBe(200);
		// The upstream must never see the raw phone number.
		expect(seen[0]?.body).not.toContain("13800138000");
		expect(seen[0]?.body).toContain("{{PHONE_");
		// The caller gets the original back.
		const json = (await res.json()) as { echo: string };
		expect(json.echo).toBe("call 13800138000");
	});

	it("forces a region-neutral Accept-Language", async () => {
		await fetch(`${relay.status().baseUrl}/v1/x`, {
			headers: { "x-veil-upstream": `http://127.0.0.1:${relayPortUpstream}`, "accept-language": "zh-CN" },
		});
		expect(seen[0]?.headers["accept-language"]).toBe("en-US,en;q=0.9");
		expect(seen[0]?.headers["accept-encoding"]).toBe("identity");
	});

	it("records a hit for the panel", async () => {
		await fetch(`${relay.status().baseUrl}/v1/x`, {
			method: "POST",
			headers: { "x-veil-upstream": `http://127.0.0.1:${relayPortUpstream}`, "content-type": "application/json" },
			body: JSON.stringify({ echo: "13800138000" }),
		});
		const hits = relay.recentHits();
		expect(hits).toHaveLength(1);
		expect(hits[0]?.types).toContain("PHONE");
		expect(hits[0]?.status).toBe(200);
	});

	it("refuses a bare path with no upstream configured", async () => {
		const res = await fetch(`${relay.status().baseUrl}/v1/messages`, { method: "POST", body: "{}" });
		expect(res.status).toBe(500);
	});

	it("answers 404 for an unknown /__veil key without forwarding", async () => {
		const res = await fetch(`${relay.status().baseUrl}/__veil/nope/v1/x`, { method: "POST", body: "{}" });
		expect(res.status).toBe(404);
		expect(seen).toHaveLength(0);
	});

	it("forwards a bare SDK path to the route's real upstream", async () => {
		// The SDK sends /v1/x with no host hint; the route table supplies the destination.
		const routed = new VeilRelay({
			host: "127.0.0.1",
			port: 0,
			rules: () => new RuleSet({ rules: builtinRules(), allowlist: DEFAULT_ALLOWLIST }),
			store,
			proxy: () => ({ kind: "none", server: "" }),
			acceptLanguage: () => "en-US,en;q=0.9",
			regionNeutral: () => true,
			bodyLimitBytes: () => 1024 * 1024,
			routes: () => ({ gw: `http://127.0.0.1:${relayPortUpstream}` }),
			defaultUpstream: () => "",
			egress: () => true,
			log: { info: () => {}, warn: () => {}, error: () => {} },
		});
		const started = await routed.start();
		try {
			const res = await fetch(`${started.baseUrl}/v1/x`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ echo: "13800138000" }),
			});
			expect(res.status).toBe(200);
			expect(seen[0]?.body).not.toContain("13800138000");
			expect(((await res.json()) as { echo: string }).echo).toBe("13800138000");
		} finally {
			await routed.stop();
		}
	});
});

describe("matchVeilRoute", () => {
	it("keeps the upstream table in step with core's VEIL_UPSTREAMS", () => {
		expect(VEIL_UPSTREAMS).toEqual(CORE_VEIL_UPSTREAMS);
	});

	it("strips the prefix and maps each key to its upstream", () => {
		expect(matchVeilRoute("/__veil/anthropic/v1/messages")).toEqual({ key: "anthropic", upstream: "https://api.anthropic.com", rest: "/v1/messages" });
		expect(matchVeilRoute("/__veil/openai/responses")?.upstream).toBe("https://api.openai.com/v1");
		expect(matchVeilRoute("/__veil/chatgpt-codex")).toEqual({ key: "chatgpt-codex", upstream: "https://chatgpt.com/backend-api/codex", rest: "/" });
	});

	it("reports an unknown key and ignores other paths", () => {
		expect(matchVeilRoute("/__veil/toString/x")?.upstream).toBeNull();
		expect(matchVeilRoute("/v1/messages")).toBeUndefined();
	});

	it("prefers an override", () => {
		expect(matchVeilRoute("/__veil/openai/x", { openai: "http://127.0.0.1:1/v1" })?.upstream).toBe("http://127.0.0.1:1/v1");
	});
});

describe("veil launch policy", () => {
	it("runs the relay when either redaction or the exit relay is on", () => {
		expect(relayWanted({ redaction: true, relay: false })).toBe(true);
		expect(relayWanted({ redaction: false, relay: true })).toBe(true);
		expect(relayWanted({ redaction: false, relay: false })).toBe(false);
	});

	it("publishes the relay address only while it listens", () => {
		expect(veilPolicy(true, { running: true, baseUrl: "http://127.0.0.1:18787" })).toEqual({ enabled: true, relayBaseUrl: "http://127.0.0.1:18787" });
		expect(veilPolicy(true, { running: false, baseUrl: "http://127.0.0.1:18787" })).toEqual({ enabled: true, relayBaseUrl: null });
		expect(veilPolicy(false, { running: true, baseUrl: "http://127.0.0.1:1" })).toEqual({ enabled: false, relayBaseUrl: "http://127.0.0.1:1" });
	});
});

interface SeenRequest {
	method: string;
	url: string;
	body: string;
	headers: Record<string, string | string[] | undefined>;
}

describe("VeilRelay native /__veil routes", () => {
	let upstream: Server;
	let relay: VeilRelay;
	let dir: string;
	let store: MappingStore;
	let seen: SeenRequest[] = [];
	let base = "";

	/** JSON echo by default; `/sse` paths answer with an Anthropic-style event stream echoing the request text. */
	const answer = (req: SeenRequest, res: ServerResponse): void => {
		const echo = req.body ? ((JSON.parse(req.body) as { echo?: string }).echo ?? "") : "";
		if (req.url.includes("sse")) {
			const token = echo.slice(5);
			const mid = Math.floor(token.length / 2);
			const delta = (text: string) => `event: content_block_delta\ndata: ${JSON.stringify({ type: "content_block_delta", delta: { type: "text_delta", text } })}\n\n`;
			res.writeHead(200, { "content-type": "text/event-stream" });
			res.write(delta(`call ${token.slice(0, mid)}`));
			setTimeout(() => res.end(`${delta(token.slice(mid))}data: [DONE]\n\n`), 10);
			return;
		}
		res.writeHead(200, { "content-type": "application/json" });
		res.end(JSON.stringify({ echo }));
	};

	beforeEach(async () => {
		dir = await mkdtemp(join(tmpdir(), "veil-native-"));
		store = new MappingStore({ path: join(dir, "m.json"), key: KEY, ttlDays: 0 });
		seen = [];
		upstream = createServer((req, res) => {
			const chunks: Buffer[] = [];
			req.on("data", (c: Buffer) => chunks.push(c));
			req.on("end", () => {
				const entry = { method: req.method ?? "", url: req.url ?? "", body: Buffer.concat(chunks).toString("utf8"), headers: req.headers };
				seen.push(entry);
				answer(entry, res);
			});
		});
		const port = await new Promise<number>((resolve) => upstream.listen(0, "127.0.0.1", () => resolve((upstream.address() as AddressInfo).port)));
		const local = `http://127.0.0.1:${port}`;
		relay = new VeilRelay({
			host: "127.0.0.1",
			port: 0,
			rules: () => new RuleSet({ rules: builtinRules(), allowlist: DEFAULT_ALLOWLIST }),
			store,
			proxy: () => ({ kind: "none", server: "" }),
			acceptLanguage: () => "en-US,en;q=0.9",
			regionNeutral: () => false,
			bodyLimitBytes: () => 1024 * 1024,
			// A gateway route and a default upstream must not capture native routes.
			routes: () => ({ gw: `http://127.0.0.1:1/__veil` }),
			defaultUpstream: () => "http://127.0.0.1:1",
			egress: () => false,
			upstreamOverride: { anthropic: local, openai: `${local}/v1`, "chatgpt-codex": `${local}/backend-api/codex` },
			log: { info: () => {}, warn: () => {}, error: () => {} },
		});
		base = (await relay.start()).baseUrl;
	});

	afterEach(async () => {
		await relay.stop();
		await new Promise<void>((resolve) => upstream.close(() => resolve()));
		await store.flush();
		await rm(dir, { recursive: true, force: true });
	});

	it("strips the prefix, keeps the query and passes auth headers through", async () => {
		const res = await fetch(`${base}/__veil/anthropic/v1/messages?beta=true`, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				authorization: "Bearer oauth-token",
				"x-api-key": "sk-ant-test",
				"anthropic-beta": "oauth-2025-04-20",
				"chatgpt-account-id": "acct-1",
				"openai-beta": "responses=experimental",
			},
			body: JSON.stringify({ echo: "call 13800138000" }),
		});
		expect(res.status).toBe(200);
		const got = seen[0];
		expect(got?.url).toBe("/v1/messages?beta=true");
		expect(got?.headers.authorization).toBe("Bearer oauth-token");
		expect(got?.headers["x-api-key"]).toBe("sk-ant-test");
		expect(got?.headers["anthropic-beta"]).toBe("oauth-2025-04-20");
		expect(got?.headers["chatgpt-account-id"]).toBe("acct-1");
		expect(got?.headers["openai-beta"]).toBe("responses=experimental");
		expect(got?.headers.host).toMatch(/^127\.0\.0\.1:\d+$/);
		expect(got?.body).not.toContain("13800138000");
		expect(got?.body).toContain("{{PHONE_");
		expect(((await res.json()) as { echo: string }).echo).toBe("call 13800138000");
	});

	it("joins the upstream base path for openai and chatgpt-codex", async () => {
		await fetch(`${base}/__veil/openai/responses`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
		await fetch(`${base}/__veil/chatgpt-codex/responses`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
		expect(seen.map((s) => s.url)).toEqual(["/v1/responses", "/backend-api/codex/responses"]);
	});

	it("restores a placeholder split across streamed SSE events", async () => {
		const res = await fetch(`${base}/__veil/anthropic/v1/sse`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ echo: "call 13800138000" }),
		});
		expect(res.headers.get("content-type")).toContain("text/event-stream");
		const text = await res.text();
		expect(seen[0]?.body).not.toContain("13800138000");
		const deltas = text
			.split("\n")
			.filter((l) => l.startsWith("data: {"))
			.map((l) => (JSON.parse(l.slice(6)) as { delta: { text: string } }).delta.text)
			.join("");
		expect(deltas).toBe("call 13800138000");
		expect(text).toContain("data: [DONE]");
	});

	it("records hits for native routes", async () => {
		await fetch(`${base}/__veil/anthropic/v1/messages`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ echo: "13800138000" }) });
		expect(relay.recentHits()[0]?.types).toContain("PHONE");
	});
});
