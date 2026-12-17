import { afterEach, describe, expect, it, vi } from "vitest";
import { createPublicKey, verify } from "node:crypto";
import { generateDeviceKey } from "../src/center-device-key.ts";
import { type CenterDevice, DeviceLinkClient, type LinkCredentials, type SocketLike } from "../src/devices/link-client.ts";

afterEach(() => {
	vi.useRealTimers();
});

class FakeSocket implements SocketLike {
	onopen: ((ev: unknown) => void) | null = null;
	onmessage: ((ev: { data: unknown }) => void) | null = null;
	onclose: ((ev: { code?: number }) => void) | null = null;
	onerror: ((ev: unknown) => void) | null = null;
	sent: Record<string, unknown>[] = [];
	closed = false;
	readonly url: string;
	constructor(url: string) {
		this.url = url;
	}
	send(data: string): void {
		this.sent.push(JSON.parse(data) as Record<string, unknown>);
	}
	close(): void {
		this.closed = true;
	}
	open(): void {
		this.onopen?.({});
	}
	deliver(frame: unknown): void {
		this.onmessage?.({ data: JSON.stringify(frame) });
	}
	serverClose(code?: number): void {
		this.onclose?.({ code });
	}
}

const key = generateDeviceKey();
const creds: LinkCredentials = { url: "wss://center.test/api/v1/devices/link", token: "tok", sid: "sid-self", key };
const dev = (id: string, extra: Partial<CenterDevice> = {}): CenterDevice => ({ id, name: id, platform: "win32", appVersion: "1", lastSeenAt: "2026-01-01T00:00:00.000Z", publicKey: null, online: true, open: true, ...extra });

function setup(opts: { credentials?: () => Promise<LinkCredentials | undefined> } = {}) {
	const sockets: FakeSocket[] = [];
	let changes = 0;
	const presence: CenterDevice[] = [];
	const relays: [string, string][] = [];
	const client = new DeviceLinkClient({
		credentials: opts.credentials ?? (async () => creds),
		name: () => "My PC",
		appVersion: "9.9.9",
		open: () => true,
		factory: (url) => {
			const s = new FakeSocket(url);
			sockets.push(s);
			return s;
		},
		onChange: () => void changes++,
		onPresence: (d) => void presence.push(d),
		onRelay: (from, data) => void relays.push([from, data]),
	});
	return { client, sockets, presence, relays, changes: () => changes };
}

const flush = () => vi.advanceTimersByTimeAsync(0);

describe("DeviceLinkClient", () => {
	it("does not connect while signed out", async () => {
		vi.useFakeTimers();
		const { client, sockets } = setup({ credentials: async () => undefined });
		client.start();
		await vi.advanceTimersByTimeAsync(120_000);
		expect(sockets).toEqual([]);
		client.stop();
	});

	it("sends a hello signed over bambao-link/v1, sid and ts", async () => {
		vi.useFakeTimers();
		const { client, sockets } = setup();
		client.start();
		await flush();
		expect(sockets).toHaveLength(1);
		expect(sockets[0]!.url).toBe(creds.url);
		sockets[0]!.open();
		const hello = sockets[0]!.sent[0] as { t: string; token: string; ts: number; sig: string; name: string; appVersion: string; open: boolean };
		expect(hello).toMatchObject({ t: "hello", token: "tok", name: "My PC", appVersion: "9.9.9", open: true });
		expect(Number.isInteger(hello.ts)).toBe(true);
		expect(Math.abs(hello.ts - Date.now() / 1000)).toBeLessThan(5);
		const pub = createPublicKey({ key: Buffer.from(key.publicKey, "base64url"), format: "der", type: "spki" });
		expect(verify(null, Buffer.from(`bambao-link/v1\nsid-self\n${hello.ts}`), pub, Buffer.from(hello.sig, "base64url"))).toBe(true);
		client.stop();
	});

	it("keeps the device table from welcome and presence, answers pings and passes relays on", async () => {
		vi.useFakeTimers();
		const { client, sockets, presence, relays } = setup();
		client.start();
		await flush();
		const s = sockets[0]!;
		s.open();
		s.deliver({ t: "welcome", self: "sid-self", devices: [dev("sid-self"), dev("sid-b", { online: false })] });
		expect(client.connected).toBe(true);
		expect(client.self).toBe("sid-self");
		expect(client.devices().map((d) => d.id)).toEqual(["sid-self", "sid-b"]);
		s.deliver({ t: "presence", device: dev("sid-b", { online: true, open: false }) });
		expect(client.device("sid-b")).toMatchObject({ online: true, open: false });
		expect(presence.map((d) => d.id)).toEqual(["sid-b"]);
		s.deliver({ t: "presence", device: dev("sid-b", { revoked: true }) });
		expect(client.device("sid-b")).toBeUndefined();
		s.deliver({ t: "ping" });
		expect(s.sent.at(-1)).toEqual({ t: "pong" });
		s.deliver({ t: "relay", from: "sid-b", data: "opaque" });
		expect(relays).toEqual([["sid-b", "opaque"]]);
		expect(client.relay("sid-b", "x")).toBe(true);
		expect(s.sent.at(-1)).toEqual({ t: "relay", to: "sid-b", data: "x" });
		client.sendState(false);
		expect(s.sent.at(-1)).toEqual({ t: "state", open: false });
		client.stop();
	});

	it("reconnects with exponential backoff from 1 s up to 30 s, and resets after a welcome", async () => {
		vi.useFakeTimers();
		const { client, sockets } = setup();
		client.start();
		await flush();
		const delays: number[] = [];
		for (let i = 0; i < 7; i++) {
			const before = sockets.length;
			sockets.at(-1)!.serverClose(1006);
			let waited = 0;
			while (sockets.length === before) {
				await vi.advanceTimersByTimeAsync(250);
				waited += 250;
			}
			delays.push(waited);
		}
		expect(delays).toEqual([1000, 2000, 4000, 8000, 16000, 30000, 30000]);
		const s = sockets.at(-1)!;
		s.open();
		s.deliver({ t: "welcome", self: "sid-self", devices: [] });
		const before = sockets.length;
		s.serverClose(1006);
		await vi.advanceTimersByTimeAsync(1000);
		expect(sockets.length).toBe(before + 1);
		client.stop();
	});

	it("does not reconnect after 4001 or 4003 until the login changes", async () => {
		vi.useFakeTimers();
		for (const code of [4001, 4003]) {
			const { client, sockets } = setup();
			client.start();
			await flush();
			sockets[0]!.serverClose(code);
			await vi.advanceTimersByTimeAsync(299_000);
			expect(sockets).toHaveLength(1);
			client.authChanged();
			await flush();
			expect(sockets).toHaveLength(2);
			client.stop();
		}
	});

	it("drops a silent link after 60 s and reconnects", async () => {
		vi.useFakeTimers();
		const { client, sockets } = setup();
		client.start();
		await flush();
		const s = sockets[0]!;
		s.open();
		s.deliver({ t: "welcome", self: "sid-self", devices: [dev("sid-self"), dev("sid-b")] });
		await vi.advanceTimersByTimeAsync(59_000);
		s.deliver({ t: "ping" });
		await vi.advanceTimersByTimeAsync(59_000);
		expect(s.closed).toBe(false);
		await vi.advanceTimersByTimeAsync(1_500);
		expect(s.closed).toBe(true);
		expect(client.connected).toBe(false);
		// Presence of the others is unknown while disconnected.
		expect(client.device("sid-b")?.online).toBe(false);
		await vi.advanceTimersByTimeAsync(1_000);
		expect(sockets).toHaveLength(2);
		client.stop();
	});

	it("retries later when the credentials cannot be fetched (Center unreachable)", async () => {
		vi.useFakeTimers();
		let calls = 0;
		const { client, sockets } = setup({
			credentials: async () => {
				if (++calls === 1) throw new Error("unreachable");
				return creds;
			},
		});
		client.start();
		await flush();
		expect(sockets).toHaveLength(0);
		await vi.advanceTimersByTimeAsync(1_000);
		expect(sockets).toHaveLength(1);
		client.stop();
	});

	it("stop closes the socket and clears the table", async () => {
		vi.useFakeTimers();
		const { client, sockets } = setup();
		client.start();
		await flush();
		sockets[0]!.open();
		sockets[0]!.deliver({ t: "welcome", self: "sid-self", devices: [dev("sid-self")] });
		client.stop();
		expect(sockets[0]!.closed).toBe(true);
		expect(client.devices()).toEqual([]);
		expect(client.connected).toBe(false);
		await vi.advanceTimersByTimeAsync(60_000);
		expect(sockets).toHaveLength(1);
	});

	it("after 4001 tries once more five minutes later, then stays refused", async () => {
		vi.useFakeTimers();
		const { client, sockets } = setup();
		client.start();
		await flush();
		sockets[0]!.serverClose(4001);
		await vi.advanceTimersByTimeAsync(5 * 60_000 - 1);
		expect(sockets).toHaveLength(1);
		await vi.advanceTimersByTimeAsync(2);
		expect(sockets).toHaveLength(2);
		sockets[1]!.serverClose(4001);
		await vi.advanceTimersByTimeAsync(3_600_000);
		expect(sockets).toHaveLength(2);
		client.stop();
	});

	it("a login change after stop does not bring the link back", async () => {
		vi.useFakeTimers();
		const { client, sockets } = setup();
		client.start();
		await flush();
		client.stop();
		client.authChanged();
		await vi.advanceTimersByTimeAsync(60_000);
		expect(sockets).toHaveLength(1);
	});
});
