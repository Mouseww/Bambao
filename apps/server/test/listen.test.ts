import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, it } from "vitest";
import { isBlockedPort, listenReachable } from "../src/listen.ts";

it("knows the ports browsers refuse to connect to", () => {
	for (const port of [1720, 2049, 6000, 6667, 10080]) expect(isBlockedPort(port)).toBe(true);
	for (const port of [7420, 1110, 47123]) expect(isBlockedPort(port)).toBe(false);
});

it("moves on when the system hands out a blocked port, and announces only the usable one", async () => {
	const server = createServer();
	const seen: number[] = [];
	const port = await new Promise<number>((resolve) => {
		// The first port the system gives is declared blocked.
		listenReachable(server, 0, "127.0.0.1", resolve, (p) => seen.push(p) === 1);
	});
	expect(seen).toHaveLength(2);
	expect(port).toBe(seen[1]);
	expect((server.address() as AddressInfo).port).toBe(port);
	await new Promise((done) => server.close(done));
});

it("keeps a port that was asked for by number", async () => {
	const probe = createServer();
	const free = await new Promise<number>((resolve) => listenReachable(probe, 0, "127.0.0.1", resolve));
	await new Promise((done) => probe.close(done));
	const server = createServer();
	const port = await new Promise<number>((resolve) => listenReachable(server, free, "127.0.0.1", resolve, () => true));
	expect(port).toBe(free);
	await new Promise((done) => server.close(done));
});
