import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { createServer as createTcpServer, type AddressInfo, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import veil from "../src/index.ts";

type Call = (params: Record<string, unknown>) => Promise<unknown>;
type Extension = (pi: unknown) => void;
interface Gateway {
	id: string;
	format: string;
	baseUrl: string;
	enabled?: boolean;
}

let dir: string;
let gateways: Gateway[];
let rpc: Map<string, Call>;
/** Address PI would call for each gateway: what the extension registered last. */
let address: Map<string, string>;
let extension: Extension;
let handlers: Map<string, () => void>;
const cleanup: (() => Promise<unknown> | unknown)[] = [];

const listen = async (server: { listen: Server["listen"]; address: Server["address"] }): Promise<number> => {
	await new Promise<void>((resolve) => void server.listen(0, "127.0.0.1", () => resolve()));
	return (server.address() as AddressInfo).port;
};

/** An upstream that answers with its own name and the path it was asked for. */
const upstream = async (name: string): Promise<string> => {
	const server = createServer((req, res) => {
		req.resume().on("end", () => {
			res.writeHead(200, { "content-type": "application/json" });
			res.end(JSON.stringify({ name, url: req.url }));
		});
	});
	const port = await listen(server);
	cleanup.push(() => {
		server.closeAllConnections();
		server.close();
	});
	return `http://127.0.0.1:${port}`;
};

const freePort = async (): Promise<number> => {
	const probe = createTcpServer();
	const port = await listen(probe as unknown as Server);
	await new Promise((resolve) => probe.close(resolve));
	return port;
};

/** What a chat does when it is opened or reloaded. */
const openChat = (): void => extension({ on: (event: string, fn: () => void) => void handlers.set(event, fn), registerProvider: (id: string, config: { baseUrl: string }) => void address.set(id, config.baseUrl) });

const post = async (base: string | undefined, path: string): Promise<{ status: number; body: Record<string, unknown> }> => {
	const res = await fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
	return { status: res.status, body: (await res.json()) as Record<string, unknown> };
};

beforeEach(async () => {
	dir = await mkdtemp(join(tmpdir(), "veil-gateway-"));
	gateways = [];
	rpc = new Map();
	address = new Map();
	handlers = new Map();
	const ctx = {
		dataDir: dir,
		log: { info: () => {}, warn: () => {}, error: () => {} },
		gateways: () => gateways,
		hooks: { gatewayTraffic: () => {} },
		policy: { contribute: () => {}, changed: () => {} },
		extension: (fn: Extension) => void (extension = fn),
		rpc: (name: string, fn: Call) => void rpc.set(name, fn),
		reloadSessions: async () => openChat(),
		notifyChanged: () => {},
		onDispose: (fn: () => Promise<void>) => void cleanup.push(fn),
	};
	await (veil as unknown as { setup(c: unknown): Promise<void> }).setup(ctx);
	await rpc.get("setRelay")!({ port: await freePort() });
});

afterEach(async () => {
	for (const fn of cleanup.splice(0).reverse()) await fn();
	await rm(dir, { recursive: true, force: true });
});

it("sends each gateway's requests to that gateway, also when their URLs end the same", async () => {
	const [a, b, c] = [await upstream("a"), await upstream("b"), await upstream("c")];
	gateways = [
		{ id: "a", format: "openai-completions", baseUrl: `${a}/v1` },
		{ id: "b", format: "openai-completions", baseUrl: `${b}/v1/` },
		{ id: "my claude", format: "anthropic-messages", baseUrl: c },
	];
	await rpc.get("setFlags")!({ relay: true });
	expect((await post(address.get("a"), "/chat/completions?x=1")).body).toEqual({ name: "a", url: "/v1/chat/completions?x=1" });
	expect((await post(address.get("b"), "/chat/completions")).body).toEqual({ name: "b", url: "/v1/chat/completions" });
	expect((await post(address.get("my claude"), "/v1/messages")).body).toEqual({ name: "c", url: "/v1/messages" });
	expect((await post(address.get("a")?.replace(/a$/, "gone"), "/x")).status).toBe(404);
});

it("goes back to the direct address when the exit proxy is switched off, with redaction still on or off", async () => {
	const a = await upstream("a");
	gateways = [{ id: "a", format: "openai-completions", baseUrl: `${a}/v1` }];
	await rpc.get("setFlags")!({ relay: true, redaction: true });
	const relayed = address.get("a");
	expect(relayed).not.toBe(`${a}/v1`);

	await rpc.get("setFlags")!({ relay: false });
	expect(address.get("a")).toBe(`${a}/v1`);
	// A reply still being written keeps the old address until it ends; it must not fail meanwhile.
	expect((await post(relayed, "/chat/completions")).body.name).toBe("a");

	await rpc.get("setFlags")!({ relay: true });
	await rpc.get("setFlags")!({ relay: false, redaction: false });
	expect(address.get("a")).toBe(`${a}/v1`);
});

it("goes back to the direct address when the plugin itself is switched off", async () => {
	const a = await upstream("a");
	gateways = [{ id: "a", format: "openai-completions", baseUrl: `${a}/v1` }];
	await rpc.get("setFlags")!({ relay: true });
	const relayed = address.get("a");
	// An ordinary reload keeps the exit proxy.
	handlers.get("session_shutdown")!();
	expect(address.get("a")).toBe(relayed);
	// Bambao disposes the plugin first, then reloads the open chats.
	await cleanup.shift()!();
	handlers.get("session_shutdown")!();
	expect(address.get("a")).toBe(`${a}/v1`);
});

it("leaves gateways alone when the exit proxy was never on", async () => {
	gateways = [{ id: "a", format: "openai-completions", baseUrl: "http://127.0.0.1:9/v1" }];
	openChat();
	expect(address.size).toBe(0);
});

/** Answers the first request of a connection and resets the connection on the second one, like an upstream that dropped an idle one. */
const flakyUpstream = async (resetFirst = false): Promise<{ url: string; connections: () => number }> => {
	let connections = 0;
	const server = createTcpServer((socket: Socket) => {
		connections++;
		let requests = 0;
		socket.on("error", () => {});
		socket.on("data", (chunk) => {
			if (!/^POST /.test(chunk.toString("latin1"))) return;
			if (resetFirst || ++requests > 1) return void socket.resetAndDestroy();
			socket.write("HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: 11\r\nconnection: keep-alive\r\n\r\n{\"ok\":true}");
		});
	});
	const port = await listen(server as unknown as Server);
	cleanup.push(() => server.close());
	return { url: `http://127.0.0.1:${port}`, connections: () => connections };
};

it("sends the request again when a kept connection turns out to be dead", async () => {
	const flaky = await flakyUpstream();
	gateways = [{ id: "a", format: "openai-completions", baseUrl: `${flaky.url}/v1` }];
	await rpc.get("setFlags")!({ relay: true });
	for (let i = 0; i < 3; i++) expect((await post(address.get("a"), "/chat/completions")).status).toBe(200);
	expect(flaky.connections()).toBe(3);
});

it("reports a reset on a new connection once, without trying again", async () => {
	const flaky = await flakyUpstream(true);
	gateways = [{ id: "a", format: "openai-completions", baseUrl: `${flaky.url}/v1` }];
	await rpc.get("setFlags")!({ relay: true });
	const res = await post(address.get("a"), "/chat/completions");
	expect(res.status).toBe(502);
	expect(JSON.stringify(res.body)).toContain("ECONNRESET");
	expect(flaky.connections()).toBe(1);
});
