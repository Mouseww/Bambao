import { pbkdf2 } from "node:crypto";
import { createServer, type Server } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocket, type WebSocketServer } from "ws";
import { asWholeList, createSocketServers, sendOrDrop } from "../src/socket-servers.ts";

/** Keeps every libuv threadpool thread busy for a while, as slow disk or DNS work does. */
function saturateThreadpool(): void {
	for (let i = 0; i < 8; i++) pbkdf2("x", "y", 3_000_000, 32, "sha256", () => {});
}

let server: Server | undefined;
afterEach(() => {
	server?.closeAllConnections();
	server?.close();
	server = undefined;
});

/** Serves `wss` on a fresh port and resolves with the server side of the first connection. */
async function connect(wss: WebSocketServer): Promise<{ serverSide: WebSocket; extensions: string }> {
	server = createServer();
	server.on("upgrade", (req, socket, head) => wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws, req)));
	await new Promise<void>((r) => server?.listen(0, "127.0.0.1", r));
	const port = (server.address() as { port: number }).port;
	const serverSide = new Promise<WebSocket>((r) => wss.once("connection", r));
	const client = new WebSocket(`ws://127.0.0.1:${port}`);
	client.on("message", () => {});
	await new Promise((r) => client.once("open", r));
	return { serverSide: await serverSide, extensions: client.extensions };
}

describe("createSocketServers", () => {
	it("compresses for remote clients", async () => {
		const { remote } = createSocketServers({ maxPayload: 1024 * 1024 });
		const { extensions } = await connect(remote);
		expect(extensions).toContain("permessage-deflate");
	});

	it("never compresses for clients on this machine", async () => {
		const { local } = createSocketServers({ maxPayload: 1024 * 1024 });
		const { extensions } = await connect(local);
		expect(extensions).toBe("");
	});

	// The regression: with compression every frame, heartbeats included, waits for zlib on the shared threadpool, so busy
	// disk or DNS work held pongs back long enough for a healthy local connection to be declared dead.
	it("answers heartbeats on a local socket while the threadpool is busy", async () => {
		const { local } = createSocketServers({ maxPayload: 1024 * 1024 });
		const { serverSide } = await connect(local);
		saturateThreadpool();
		serverSide.send("x".repeat(64 * 1024));
		const sent = Date.now();
		serverSide.ping();
		await new Promise((r) => serverSide.once("pong", r));
		expect(Date.now() - sent).toBeLessThan(300);
	});
});

describe("asWholeList", () => {
	const run = (id: string) => ({ id, callId: id, agent: "scout", task: "t", state: "running" as const, background: false, startedAt: 0, stoppable: true });
	const all = () => [run("a"), run("b")];

	// An app released before `subagents_patch` ignores it: its cards for running subagents would never appear.
	it("turns a patch into the whole list, under the event older clients know", () => {
		const frame = asWholeList({ type: "event", sessionId: "s1", event: { type: "subagents_patch", runs: [run("b")] } }, all);
		expect(frame).toEqual({ type: "event", sessionId: "s1", event: { type: "subagents_update", runs: all() } });
	});

	it("leaves every other frame alone", () => {
		const runs = vi.fn(all);
		expect(asWholeList({ type: "sessions.changed" }, runs)).toBeUndefined();
		expect(asWholeList({ type: "event", sessionId: "s1", event: { type: "agent_start" } }, runs)).toBeUndefined();
		expect(runs).not.toHaveBeenCalled();
	});
});

describe("sendOrDrop", () => {
	const socket = (bufferedAmount: number) => ({ bufferedAmount, send: vi.fn(), terminate: vi.fn() });

	it("sends to a client that keeps up", () => {
		const ws = socket(10);
		expect(sendOrDrop(ws, "frame", 100)).toBe(true);
		expect(ws.send).toHaveBeenCalledWith("frame");
		expect(ws.terminate).not.toHaveBeenCalled();
	});

	// Unsent frames sit in this process's heap, so a viewer that stopped reading must not keep collecting them.
	it("ends the socket of a client that is too far behind", () => {
		const ws = socket(101);
		expect(sendOrDrop(ws, "frame", 100)).toBe(false);
		expect(ws.send).not.toHaveBeenCalled();
		expect(ws.terminate).toHaveBeenCalled();
	});
});
