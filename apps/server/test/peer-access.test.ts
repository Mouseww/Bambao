import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { BeforeCall, BusSession, ToolBus } from "@bambao/core";
import { describe, expect, it, vi } from "vitest";
import { isPeerMcpPath, MAX_GRANTS, PeerAccessHub, peerToken } from "../src/peer-access.ts";

const allow: BeforeCall = () => ({ allow: true });
const fakeSession = (id: string): BusSession => ({ id, url: "http://127.0.0.1:1/mcp/" + id, token: "bus-" + id, close: vi.fn(), running: () => 0 }) as unknown as BusSession;

function make(file?: string) {
	const sessions: BusSession[] = [];
	const opener = vi.fn(async (_bus: ToolBus, _cwd: string, _on: unknown, id?: string, _guard?: BeforeCall) => {
		const s = fakeSession(id ?? "x");
		sessions.push(s);
		return s;
	});
	return { sessions, opener, hub: new PeerAccessHub(async () => ({}) as ToolBus, () => undefined, opener as never, file) };
}

function exchange(token: string | undefined, url = "/peer-mcp") {
	const req = { headers: token ? { authorization: `Bearer ${token}` } : {}, url, method: "POST" } as unknown as IncomingMessage;
	const out: { status?: number; body?: string } = {};
	const res = { writeHead: (s: number) => void (out.status = s), end: (b?: string) => void (out.body = b), on: () => undefined } as unknown as ServerResponse;
	return { req, res, out };
}

const dir = () => mkdtempSync(join(tmpdir(), "peer-"));

describe("peer access paths", () => {
	it("recognises its own path only", () => {
		expect(isPeerMcpPath("/peer-mcp")).toBe(true);
		expect(isPeerMcpPath("/peer-mcp/abc?x=1")).toBe(true);
		expect(isPeerMcpPath("/web-mcp")).toBe(false);
		expect(isPeerMcpPath("/peer-mcpx")).toBe(false);
	});
	it("reads the token from the header or the path", () => {
		expect(peerToken({ headers: { authorization: "Bearer abc" }, url: "/peer-mcp" })).toBe("abc");
		expect(peerToken({ headers: {}, url: "/peer-mcp/xyz?a=1" })).toBe("xyz");
		expect(peerToken({ headers: {}, url: "/peer-mcp" })).toBe("");
	});
});

describe("PeerAccessHub", () => {
	it("opens one bus session per chat with its own token, and hands the chat's guard to it", async () => {
		const { hub, opener } = make();
		const a = await hub.open("peer-1", dir(), allow);
		const b = await hub.open("peer-2", dir(), allow);
		expect(a.token).not.toBe(b.token);
		expect(opener.mock.calls.map((c) => c[3])).toEqual(["peer-1", "peer-2"]);
		expect(opener.mock.calls[0]![4]).toBe(allow);
	});
	it("refuses a folder that does not exist", async () => {
		await expect(make().hub.open("peer-1", join(tmpdir(), "no-such-folder-peer"), allow)).rejects.toThrow();
	});
	it("answers 401 to a missing, wrong or ended token", async () => {
		const { hub } = make();
		const g = await hub.open("peer-1", dir(), allow);
		for (const token of [undefined, "wrong"]) {
			const e = exchange(token);
			await hub.handle(e.req, e.res);
			expect(e.out.status).toBe(401);
		}
		expect(await hub.close("peer-1")).toBe(true);
		const e = exchange(g.token);
		await hub.handle(e.req, e.res);
		expect(e.out.status).toBe(401);
	});
	it("replacing a chat's grant closes the old bus session", async () => {
		const { hub, sessions } = make();
		await hub.open("peer-1", dir(), allow);
		await hub.open("peer-1", dir(), allow);
		expect(sessions[0]!.close).toHaveBeenCalledOnce();
		expect(hub.size).toBe(1);
	});
	it("keeps a chat's token across a restart, and forgets it once the chat is deleted", async () => {
		const file = join(dir(), "peer-grants.json");
		const first = make(file);
		const { token } = await first.hub.open("peer-1", dir(), allow);
		first.hub.dispose();
		const second = make(file);
		expect((await second.hub.open("peer-1", dir(), allow)).token).toBe(token);
		await second.hub.close("peer-1");
		const third = make(file);
		expect((await third.hub.open("peer-1", dir(), allow)).token).not.toBe(token);
	});
	it("stops serving on dispose but a restarted hub does not honour a token until the chat reopens it", async () => {
		const file = join(dir(), "peer-grants.json");
		const a = make(file);
		const { token } = await a.hub.open("peer-1", dir(), allow);
		a.hub.dispose();
		const b = make(file);
		const e = exchange(token);
		await b.hub.handle(e.req, e.res);
		expect(e.out.status).toBe(401);
	});
	it("caps how many chats are lent at once", async () => {
		const { hub } = make();
		for (let i = 0; i < MAX_GRANTS; i++) await hub.open(`peer-${i}`, dir(), allow);
		await expect(hub.open("peer-x", dir(), allow)).rejects.toThrow();
	});
});
