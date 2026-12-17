// Test doubles for the device link shared by the device tests: a fake Center that relays blind, and its sockets.
import { linkPayload, verifyBytes, type DeviceKey } from "../src/center-device-key.ts";
import type { CenterDevice, SocketLike } from "../src/devices/link-client.ts";

/** A stand-in for the Center's /api/v1/devices/link: checks hello, lists devices, relays blind, pushes presence. */
export class FakeCenter {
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

export class FakeConn implements SocketLike {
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

export async function until(check: () => boolean | Promise<boolean>, ms = 2000): Promise<void> {
	const end = Date.now() + ms;
	while (!(await check())) {
		if (Date.now() > end) throw new Error("timed out waiting");
		await new Promise((r) => setTimeout(r, 5));
	}
}
