import { createHash } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { generateDeviceKey, linkPayload, signBytes, verifyBytes, type DeviceKey } from "../src/center-device-key.ts";
import { DeviceHub, fingerprintOf } from "../src/devices/device-hub.ts";
import { hs1Payload, initiate } from "../src/devices/e2e.ts";
import type { CenterDevice, LinkCredentials, SocketLike } from "../src/devices/link-client.ts";

/** A stand-in for the Center's /api/v1/devices/link: checks hello, lists devices, relays blind, pushes presence. */
class FakeCenter {
	readonly keys = new Map<string, DeviceKey>();
	readonly conns = new Map<string, FakeConn>();
	readonly opens = new Map<string, boolean>();
	readonly relayed: string[] = [];
	/** When set, relay frames are swallowed (to test timeouts). */
	blackhole = false;

	view(sid: string): CenterDevice {
		return { id: sid, name: `PC-${sid}`, platform: "win32", appVersion: "1", lastSeenAt: "2026-12-01T00:00:00.000Z", publicKey: this.keys.get(sid)?.publicKey ?? null, online: this.conns.has(sid), open: this.opens.get(sid) ?? true };
	}

	connect(conn: FakeConn): void {
		conn.onHello = (hello) => {
			const sid = conn.sid;
			const key = this.keys.get(sid);
			if (!key || !verifyBytes(key.publicKey, linkPayload(sid, hello.ts as number), String(hello.sig))) return conn.serverClose(4001);
			this.opens.set(sid, hello.open === true);
			this.conns.set(sid, conn);
			conn.push({ t: "welcome", self: sid, devices: [...this.keys.keys()].map((id) => this.view(id)) });
			this.presence(sid);
		};
		conn.onFrame = (f) => {
			if (f.t === "relay") {
				this.relayed.push(String(f.data));
				if (this.blackhole) return;
				const target = this.conns.get(String(f.to));
				if (!target) return conn.push({ t: "undeliverable", to: f.to, reason: this.keys.has(String(f.to)) ? "offline" : "unknown" });
				target.push({ t: "relay", from: conn.sid, data: f.data });
			} else if (f.t === "state") {
				this.opens.set(conn.sid, f.open === true);
				this.presence(conn.sid);
			}
		};
	}

	disconnect(sid: string): void {
		const c = this.conns.get(sid);
		if (!c) return;
		this.conns.delete(sid);
		c.serverClose(1006);
		this.presence(sid);
	}

	presence(sid: string): void {
		for (const [id, c] of this.conns) if (id !== sid) c.push({ t: "presence", device: this.view(sid) });
	}
}

class FakeConn implements SocketLike {
	onopen: ((ev: unknown) => void) | null = null;
	onmessage: ((ev: { data: unknown }) => void) | null = null;
	onclose: ((ev: { code?: number }) => void) | null = null;
	onerror: ((ev: unknown) => void) | null = null;
	onHello: (f: Record<string, unknown>) => void = () => {};
	onFrame: (f: Record<string, unknown>) => void = () => {};
	readonly sid: string;
	constructor(sid: string) {
		this.sid = sid;
		setTimeout(() => this.onopen?.({}), 0);
	}
	send(data: string): void {
		const f = JSON.parse(data) as Record<string, unknown>;
		setTimeout(() => (f.t === "hello" ? this.onHello(f) : this.onFrame(f)), 0);
	}
	push(frame: unknown): void {
		setTimeout(() => this.onmessage?.({ data: JSON.stringify(frame) }), 0);
	}
	serverClose(code: number): void {
		setTimeout(() => this.onclose?.({ code }), 0);
	}
	close(): void {}
}

const hubs: DeviceHub[] = [];
afterEach(() => {
	for (const h of hubs.splice(0)) h.stop();
});

function makeHub(center: FakeCenter, sid: string, opts: { open?: boolean; signedIn?: boolean; handshakeTimeoutMs?: number; rpcTimeoutMs?: number; key?: DeviceKey } = {}) {
	const key = opts.key ?? generateDeviceKey();
	center.keys.set(sid, key);
	let open = opts.open ?? true;
	let changes = 0;
	let credentialCalls = 0;
	const signedIn = opts.signedIn ?? true;
	const creds: LinkCredentials = { url: "wss://center.test/api/v1/devices/link", token: "t", sid, key };
	const hub = new DeviceHub({
		credentials: async () => {
			credentialCalls++;
			return signedIn ? creds : undefined;
		},
		signedIn: async () => signedIn,
		isOpen: () => open,
		appVersion: "0.51.0",
		name: () => `PC-${sid}`,
		onChanged: () => void changes++,
		factory: () => {
			const c = new FakeConn(sid);
			center.connect(c);
			return c;
		},
		...(opts.handshakeTimeoutMs ? { handshakeTimeoutMs: opts.handshakeTimeoutMs } : {}),
		...(opts.rpcTimeoutMs ? { rpcTimeoutMs: opts.rpcTimeoutMs } : {}),
	});
	hubs.push(hub);
	return { hub, key, setOpen: (v: boolean) => void (open = v), changes: () => changes, credentialCalls: () => credentialCalls };
}

async function until(check: () => boolean | Promise<boolean>, ms = 2000): Promise<void> {
	const end = Date.now() + ms;
	while (!(await check())) {
		if (Date.now() > end) throw new Error("timed out waiting");
		await new Promise((r) => setTimeout(r, 5));
	}
}

describe("DeviceHub", () => {
	it("two hubs see each other and ping through the relay with E2E", async () => {
		const center = new FakeCenter();
		const a = makeHub(center, "sid-a");
		const b = makeHub(center, "sid-b");
		a.hub.start();
		b.hub.start();
		await until(async () => (await a.hub.state()).devices.find((d) => d.id === "sid-b")?.online === true);
		const s = await a.hub.state();
		expect(s).toMatchObject({ signedIn: true, connected: true, self: "sid-a", open: true, serving: [] });
		const me = s.devices.find((d) => d.self);
		expect(me?.id).toBe("sid-a");
		const other = s.devices.find((d) => d.id === "sid-b");
		expect(other).toMatchObject({ name: "PC-sid-b", platform: "win32", online: true, open: true, self: false, lastSeenAt: Date.parse("2026-12-01T00:00:00.000Z") });
		expect(other?.fingerprint).toMatch(/^[0-9A-F]{4} [0-9A-F]{4}$/);

		const r = await a.hub.ping("sid-b");
		expect(r.ms).toBeGreaterThanOrEqual(0);
		// And back the other way, reusing nothing from the first direction's initiator role.
		await expect(b.hub.ping("sid-a")).resolves.toMatchObject({ ms: expect.any(Number) });
		// The Center only ever saw opaque frames: no plaintext method name crosses it.
		expect(center.relayed.length).toBeGreaterThan(0);
		expect(center.relayed.some((d) => d.includes("ping"))).toBe(false);
	});

	it("both sides handshaking at once still agree on one session", async () => {
		const center = new FakeCenter();
		const a = makeHub(center, "sid-a");
		const b = makeHub(center, "sid-b");
		a.hub.start();
		b.hub.start();
		await until(async () => (await a.hub.state()).devices.some((d) => d.id === "sid-b" && d.online) && (await b.hub.state()).devices.some((d) => d.id === "sid-a" && d.online));
		const [ra, rb] = await Promise.all([a.hub.ping("sid-b"), b.hub.ping("sid-a")]);
		expect(ra.ms).toBeGreaterThanOrEqual(0);
		expect(rb.ms).toBeGreaterThanOrEqual(0);
		await expect(a.hub.ping("sid-b")).resolves.toBeDefined();
		await expect(b.hub.ping("sid-a")).resolves.toBeDefined();
	});

	it("ping works while closed, other methods are refused with not_open", async () => {
		const center = new FakeCenter();
		const a = makeHub(center, "sid-a");
		const b = makeHub(center, "sid-b", { open: false });
		b.hub.register("work", { handler: () => "done" });
		a.hub.start();
		b.hub.start();
		await until(async () => (await a.hub.state()).devices.some((d) => d.id === "sid-b" && d.online));
		expect((await a.hub.state()).devices.find((d) => d.id === "sid-b")?.open).toBe(false);
		await expect(a.hub.ping("sid-b")).resolves.toBeDefined();
		await expect(a.hub.request("sid-b", "work", {})).rejects.toMatchObject({ code: "not_open" });
		b.setOpen(true);
		b.hub.openChanged();
		await until(async () => (await a.hub.state()).devices.find((d) => d.id === "sid-b")?.open === true);
		await expect(a.hub.request("sid-b", "work", {})).resolves.toBe("done");
	});

	it("fails waiting requests with device_offline when the peer goes offline", async () => {
		const center = new FakeCenter();
		const a = makeHub(center, "sid-a");
		const b = makeHub(center, "sid-b");
		b.hub.register("hang", { handler: () => new Promise(() => {}) });
		a.hub.start();
		b.hub.start();
		await until(async () => (await a.hub.state()).devices.some((d) => d.id === "sid-b" && d.online));
		await a.hub.ping("sid-b");
		const p = a.hub.request("sid-b", "hang", {});
		const failed = expect(p).rejects.toMatchObject({ code: "device_offline" });
		await new Promise((r) => setTimeout(r, 20));
		center.disconnect("sid-b");
		await failed;
		await expect(a.hub.ping("sid-b")).rejects.toMatchObject({ code: "deviceUnreachable" });
	});

	it("gives up a handshake after the timeout", async () => {
		const center = new FakeCenter();
		const a = makeHub(center, "sid-a", { handshakeTimeoutMs: 50 });
		const b = makeHub(center, "sid-b");
		a.hub.start();
		b.hub.start();
		await until(async () => (await a.hub.state()).devices.some((d) => d.id === "sid-b" && d.online));
		center.blackhole = true;
		await expect(a.hub.request("sid-b", "ping", {})).rejects.toMatchObject({ code: "handshake_timeout" });
		await expect(a.hub.ping("sid-b")).rejects.toMatchObject({ code: "deviceUnreachable" });
	});

	it("unknown and own ids are refused without touching the Center", async () => {
		const center = new FakeCenter();
		const a = makeHub(center, "sid-a");
		a.hub.start();
		await until(async () => (await a.hub.state()).connected);
		const before = center.relayed.length;
		await expect(a.hub.ping("sid-zzz")).rejects.toMatchObject({ code: "deviceNotFound" });
		await expect(a.hub.ping("sid-a")).rejects.toMatchObject({ code: "deviceNotFound" });
		expect(center.relayed.length).toBe(before);
	});

	it("signed out: no connection attempt and an empty list", async () => {
		const center = new FakeCenter();
		const a = makeHub(center, "sid-a", { signedIn: false });
		a.hub.start();
		await new Promise((r) => setTimeout(r, 30));
		expect(center.conns.size).toBe(0);
		expect(a.credentialCalls()).toBe(1);
		expect(await a.hub.state()).toEqual({ signedIn: false, connected: false, open: true, devices: [], serving: [] });
		await expect(a.hub.ping("sid-b")).rejects.toMatchObject({ code: "centerNotLoggedIn" });
	});

	it("keeps the serving register, groups it per device and ends it on disconnect", async () => {
		const center = new FakeCenter();
		const a = makeHub(center, "sid-a");
		const b = makeHub(center, "sid-b");
		a.hub.start();
		b.hub.start();
		await until(async () => (await a.hub.state()).devices.some((d) => d.id === "sid-b" && d.online));
		await a.hub.ping("sid-b");
		let ended = 0;
		a.hub.serve({ deviceId: "sid-b", models: ["m1"], since: 2000, end: () => void ended++ });
		const remove = a.hub.serve({ deviceId: "sid-b", models: ["m1", "m2"], since: 1000, end: () => void ended++ });
		expect((await a.hub.state()).serving).toEqual([{ deviceId: "sid-b", deviceName: "PC-sid-b", sessions: 2, since: 1000, models: ["m1", "m2"] }]);
		remove();
		expect((await a.hub.state()).serving).toMatchObject([{ sessions: 1, since: 2000 }]);
		const changes = a.changes();
		a.hub.disconnect("sid-b");
		expect(ended).toBe(1);
		expect(a.changes()).toBeGreaterThan(changes);
		expect((await a.hub.state()).serving).toEqual([]);
		// The encrypted session was dropped; the next ping handshakes again and still works.
		const hs1Before = center.relayed.filter((d) => d.includes('"hs1"')).length;
		await a.hub.ping("sid-b");
		expect(center.relayed.filter((d) => d.includes('"hs1"')).length).toBe(hs1Before + 1);
	});
});

const peersOf = (hub: DeviceHub): Map<string, unknown> => (hub as unknown as { peers: Map<string, unknown> }).peers;
const hs1Count = (center: FakeCenter): number => center.relayed.filter((d) => d.includes('"hs1"')).length;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function linked(opts: { a?: Parameters<typeof makeHub>[2]; b?: Parameters<typeof makeHub>[2] } = {}) {
	const center = new FakeCenter();
	const a = makeHub(center, "sid-a", opts.a);
	const b = makeHub(center, "sid-b", opts.b);
	a.hub.start();
	b.hub.start();
	await until(async () => (await a.hub.state()).devices.some((d) => d.id === "sid-b" && d.online) && (await b.hub.state()).devices.some((d) => d.id === "sid-a" && d.online));
	return { center, a, b };
}

describe("DeviceHub session recovery", () => {
	it("a peer that restarted with the same id answers rst, so the next request handshakes again instead of timing out", async () => {
		const { center, a, b } = await linked({ a: { rpcTimeoutMs: 20_000 } });
		await a.hub.ping("sid-b");
		b.hub.stop();
		const b2 = makeHub(center, "sid-b", { key: b.key });
		b2.hub.start();
		await until(async () => (await b2.hub.state()).connected);
		const started = Date.now();
		await expect(a.hub.ping("sid-b")).rejects.toMatchObject({ code: "deviceUnreachable" });
		expect(Date.now() - started).toBeLessThan(2000);
		await expect(a.hub.ping("sid-b")).resolves.toMatchObject({ ms: expect.any(Number) });
	});

	it("a request timeout drops the session so the next request handshakes again", async () => {
		const { center, a } = await linked();
		await a.hub.ping("sid-b");
		center.blackhole = true;
		await expect(a.hub.request("sid-b", "ping", {}, { timeoutMs: 50 })).rejects.toMatchObject({ code: "timeout" });
		center.blackhole = false;
		const before = hs1Count(center);
		await a.hub.ping("sid-b");
		expect(hs1Count(center)).toBe(before + 1);
	});

	it("a replayed hs1 does not tear down the live session", async () => {
		const { center, a } = await linked({ a: { rpcTimeoutMs: 500 } });
		await a.hub.ping("sid-b");
		const hs1 = center.relayed.find((d) => d.includes('"hs1"'))!;
		center.conns.get("sid-b")!.push({ t: "relay", from: "sid-a", data: hs1 });
		await sleep(20);
		const before = hs1Count(center);
		await expect(a.hub.ping("sid-b")).resolves.toBeDefined();
		expect(hs1Count(center)).toBe(before);
	});

	it("a new hs1 stays pending: the old session keeps working until the new one is used", async () => {
		const { center, a } = await linked({ a: { rpcTimeoutMs: 500 } });
		await a.hub.ping("sid-b");
		const fresh = initiate(a.key, "sid-a", "sid-b", "0.51.0");
		center.conns.get("sid-b")!.push({ t: "relay", from: "sid-a", data: JSON.stringify(fresh.frame) });
		await sleep(20);
		await expect(a.hub.ping("sid-b")).resolves.toBeDefined();
	});

	it("a low-order one-off key in an hs1 fails cleanly and the hub keeps working", async () => {
		const { center, a, b } = await linked();
		const now = Math.floor(Date.now() / 1000);
		const zero = Buffer.alloc(32).toString("base64url");
		const frame = { k: "hs1", eph: zero, ts: now, v: "1", sig: signBytes(b.key, hs1Payload("sid-b", "sid-a", zero, now)) };
		center.conns.get("sid-a")!.push({ t: "relay", from: "sid-b", data: JSON.stringify(frame) });
		await sleep(20);
		await expect(a.hub.ping("sid-b")).resolves.toBeDefined();
	});

	it("drops the session when the peer's public key changes in presence", async () => {
		const { center, a } = await linked();
		await a.hub.ping("sid-b");
		expect(peersOf(a.hub).has("sid-b")).toBe(true);
		center.conns.get("sid-a")!.push({ t: "presence", device: { ...center.view("sid-b"), publicKey: generateDeviceKey().publicKey } });
		await until(() => !peersOf(a.hub).has("sid-b"));
	});

	it("an hs1 that does not verify leaves no peer entry behind", async () => {
		const { center, a } = await linked();
		const now = Math.floor(Date.now() / 1000);
		const forged = { k: "hs1", eph: Buffer.alloc(32, 9).toString("base64url"), ts: now, v: "1", sig: "AAAA" };
		center.conns.get("sid-a")!.push({ t: "relay", from: "sid-b", data: JSON.stringify(forged) });
		await sleep(20);
		expect(peersOf(a.hub).has("sid-b")).toBe(false);
	});

	it("an undeliverable right after the session was set up does not drop it", async () => {
		const { center, a } = await linked();
		await a.hub.ping("sid-b");
		center.conns.get("sid-a")!.push({ t: "undeliverable", to: "sid-b", reason: "offline" });
		await sleep(20);
		const before = hs1Count(center);
		await a.hub.ping("sid-b");
		expect(hs1Count(center)).toBe(before);
	});
});

describe("fingerprintOf", () => {
	it("matches the Center's deviceKey (sha256 of the key string, first 8 hex) in two upper-case groups", () => {
		const pk = generateDeviceKey().publicKey;
		const hex = createHash("sha256").update(pk).digest("hex").slice(0, 8).toUpperCase();
		expect(fingerprintOf(pk)).toBe(`${hex.slice(0, 4)} ${hex.slice(4)}`);
		expect(fingerprintOf(null, "7f3a21c9")).toBe("7F3A 21C9");
		expect(fingerprintOf(null)).toBe("");
	});
});
