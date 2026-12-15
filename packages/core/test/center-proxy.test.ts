import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { SigningProxy, type Ticket } from "../src/center-proxy.ts";

const servers: Server[] = [];
const proxies: SigningProxy[] = [];
afterEach(() => {
	for (const s of servers.splice(0)) s.close();
	for (const p of proxies.splice(0)) p.stop();
});

async function upstream(handler: (ticket: string | undefined) => { status: number; body: string }): Promise<string> {
	const server = createServer((req, res) => {
		const { status, body } = handler(req.headers["x-bambao-ticket"] as string | undefined);
		res.writeHead(status, { "content-type": "application/json" }).end(body);
	});
	await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
	servers.push(server);
	return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const ticket = (name: string): Ticket => ({ ticket: name, signKey: "a2V5", renewAt: Date.now() + 60_000 });

describe("SigningProxy", () => {
	it("shakes hands again and retries once when the Center answers 403 client_required", async () => {
		const origin = await upstream((t) => (t === "fresh" ? { status: 200, body: '{"ok":true}' } : { status: 403, body: '{"code":"client_required"}' }));
		const forced: boolean[] = [];
		const proxy = new SigningProxy({ origin, ticket: async (force) => (forced.push(force), ticket(force ? "fresh" : "stale")) });
		proxies.push(proxy);
		const res = await fetch(`${await proxy.start()}/ai/api/v1/models`);
		expect(res.status).toBe(200);
		expect(forced).toEqual([false, true]);
	});

	it("does not retry a 403 that is not about the ticket", async () => {
		const origin = await upstream(() => ({ status: 403, body: '{"code":"forbidden"}' }));
		const forced: boolean[] = [];
		const proxy = new SigningProxy({ origin, ticket: async (force) => (forced.push(force), ticket("stale")) });
		proxies.push(proxy);
		const res = await fetch(`${await proxy.start()}/ai/api/v1/models`);
		expect(res.status).toBe(403);
		expect(await res.text()).toContain("forbidden");
		expect(forced).toEqual([false]);
	});
});
