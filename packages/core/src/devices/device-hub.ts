// This machine's side of "My devices" (docs/own-device-models-phase1.md §2): the Center link while signed in, one
// end-to-end encrypted session per peer device (handshaken on demand), the peer RPC on top of it, and the register
// of work this machine is running for other devices. Owned by BambaoHost.
import { createHash } from "node:crypto";
import { hostname } from "node:os";
import { AppError, type DevicesState, type MyDeviceInfo, type ServingInfo } from "@bambao/protocol";
import { complete, E2E_SKEW_S, type E2ESession, type Hs1Frame, initiate, type Initiation, makeRst, type MsgFrame, parseE2EFrame, respond, verifyRst } from "./e2e.ts";
import { type CenterDevice, DeviceLinkClient, type DeviceLinkOptions, type LinkCredentials, type SocketFactory } from "./link-client.ts";
import { type PeerMethod, PeerRpc, PeerRpcError, type RequestOptions } from "./peer-rpc.ts";

export const HANDSHAKE_TIMEOUT_MS = 10_000;
/** At most one rst per peer in this window. */
export const RST_INTERVAL_MS = 5_000;
/** An hs1 whose one-off key was seen this recently is a replay and is dropped. */
const SEEN_EPH_MS = E2E_SKEW_S * 1000;
/** An undeliverable this soon after a session was set up was sent before it (for the old peer) and is ignored. */
const UNDELIVERABLE_GRACE_MS = 2_000;

export interface DeviceHubOptions {
	credentials: () => Promise<LinkCredentials | undefined>;
	signedIn: () => Promise<boolean>;
	/** The user's "open to my other devices" switch. */
	isOpen: () => boolean;
	appVersion: string;
	/** Name shown to the other devices; the machine's host name by default. */
	name?: () => string;
	/** Something the client shows changed: list, presence, connection, open switch or serving. */
	onChanged: () => void;
	factory?: SocketFactory;
	handshakeTimeoutMs?: number;
	rpcTimeoutMs?: number;
	/** Timing overrides for the link (tests). */
	link?: Pick<DeviceLinkOptions, "backoffMinMs" | "backoffMaxMs" | "idleMs">;
	log?: (msg: string) => void;
}

/** Work this machine runs for another device (steps 2 and 3 register here). */
export interface InboundSession {
	deviceId: string;
	models: string[];
	/** Epoch ms; now by default. */
	since?: number;
	/** Stops the work; called by `disconnect(deviceId)`. */
	end: () => void;
}

/** What in-process listeners hear (the device models of step 2): any change, a revoked device, a new E2E session. */
export type HubEvent = { type: "changed" } | { type: "revoked"; id: string } | { type: "established"; id: string } | { type: "closed" };

/** Serving-register changes reach the clients at most this often (B registers per stream). */
export const SERVING_CHANGE_MS = 1000;

/** Another device of the account as last seen on the link. */
export interface PeerDevice {
	id: string;
	name: string;
	online: boolean;
	open: boolean;
}

interface Waiter {
	resolve: (rpc: PeerRpc) => void;
	reject: (err: Error) => void;
}

interface Peer {
	/** The peer's device key when this entry was made; a different key in presence ends the session. */
	publicKey: string;
	session?: E2ESession;
	/** Epoch ms the current session was set up. */
	establishedAt?: number;
	/** A session answered to a new hs1 while another was live; it replaces that one once a message under it opens. */
	pending?: E2ESession;
	rpc?: PeerRpc;
	init?: Initiation;
	initTimer?: ReturnType<typeof setTimeout>;
	waiters: Waiter[];
}

/** First 8 hex characters of sha256 over the public key string, as the Center computes `deviceKey`; "7F3A 21C9". */
export function fingerprintOf(publicKey: string | null | undefined, deviceKey?: string | null): string {
	const hex = (publicKey ? createHash("sha256").update(publicKey).digest("hex").slice(0, 8) : (deviceKey ?? "").slice(0, 8)).toUpperCase();
	return hex.length === 8 ? `${hex.slice(0, 4)} ${hex.slice(4)}` : "";
}

const epochMs = (iso: string | undefined): number | null => {
	const t = iso ? Date.parse(iso) : Number.NaN;
	return Number.isFinite(t) ? t : null;
};

function toInfo(d: CenterDevice, self: string | undefined): MyDeviceInfo {
	return {
		id: d.id,
		name: d.name || d.clientName || "",
		platform: d.platform ?? "",
		appVersion: d.appVersion ?? "",
		online: d.online === true,
		open: d.open === true,
		lastSeenAt: epochMs(d.lastSeenAt),
		fingerprint: fingerprintOf(d.publicKey, d.deviceKey),
		self: d.id === self,
	};
}

/** The hub speaks in peer-RPC codes; the RPC surface answers with the app's localisable errors. */
function toAppError(err: unknown): unknown {
	if (!(err instanceof PeerRpcError)) return err;
	if (err.code === "not_open") return new AppError("deviceRefused");
	if (err.code === "unknown_device") return new AppError("deviceNotFound");
	if (err.code === "signed_out") return new AppError("centerNotLoggedIn");
	return new AppError("deviceUnreachable");
}

export class DeviceHub {
	private readonly opts: DeviceHubOptions;
	private readonly link: DeviceLinkClient;
	private creds: LinkCredentials | undefined;
	private readonly peers = new Map<string, Peer>();
	private readonly methods = new Map<string, PeerMethod>();
	private readonly inbound = new Map<number, InboundSession & { since: number }>();
	private inboundSeq = 0;
	/** One-off keys of verified hs1 frames -> epoch ms until which a repeat is treated as a replay. */
	private readonly seenEph = new Map<string, number>();
	/** Peer id -> epoch ms of the last rst sent to it. */
	private readonly lastRst = new Map<string, number>();
	private readonly listeners = new Set<(e: HubEvent) => void>();
	/** Peer id -> how many E2E sessions have been set up with it. */
	private readonly epochs = new Map<string, number>();
	private servingTimer: ReturnType<typeof setTimeout> | undefined;
	private servingPending = false;

	constructor(opts: DeviceHubOptions) {
		this.opts = opts;
		this.link = new DeviceLinkClient({
			credentials: async () => {
				const c = await opts.credentials();
				this.creds = c;
				return c;
			},
			name: opts.name ?? (() => hostname()),
			appVersion: opts.appVersion,
			open: opts.isOpen,
			...(opts.factory ? { factory: opts.factory } : {}),
			...(opts.link ?? {}),
			...(opts.log ? { log: opts.log } : {}),
			onChange: () => this.changed(),
			onPresence: (d) => {
				if (d.revoked) this.notify({ type: "revoked", id: d.id });
				if (d.revoked || !d.online) return this.dropPeer(d.id);
				// A new device key means a new device behind the same id: nothing from the old session may carry over.
				const peer = this.peers.get(d.id);
				if (peer && peer.publicKey !== d.publicKey) this.dropPeer(d.id);
			},
			onRelay: (from, data) => {
				try {
					this.onRelay(from, data);
				} catch (err) {
					this.opts.log?.(`[devices] handling a frame from ${from} failed: ${String(err)}`);
				}
			},
			onUndeliverable: (to) => {
				const at = this.peers.get(to)?.establishedAt;
				if (at !== undefined && Date.now() - at < UNDELIVERABLE_GRACE_MS) return;
				this.dropPeer(to);
			},
			onDisconnect: () => {
				for (const id of [...this.peers.keys()]) this.dropPeer(id);
			},
		});
		this.register("ping", { always: true, handler: () => ({ at: Date.now() }) });
	}

	/** Connects while signed in; does nothing (and asks nothing) while signed out. */
	start(): void {
		this.link.start();
	}

	stop(): void {
		for (const id of [...this.peers.keys()]) this.dropPeer(id);
		if (this.servingTimer) clearTimeout(this.servingTimer);
		this.servingTimer = undefined;
		this.servingPending = false;
		this.link.stop();
	}

	/** Called by the Center client after a sign-in or sign-out. */
	authChanged(): void {
		for (const id of [...this.peers.keys()]) this.dropPeer(id);
		this.creds = undefined;
		this.link.authChanged();
		this.changed();
	}

	/** The open switch changed: tell the Center and the clients. */
	openChanged(): void {
		const open = this.opts.isOpen();
		this.link.sendState(open);
		// Work running for other devices stops with the switch (pi-serve listens for this).
		if (!open) this.notify({ type: "closed" });
		this.changed();
	}

	/** Listens to the hub in-process; the returned function stops listening. */
	subscribe(listener: (e: HubEvent) => void): () => void {
		this.listeners.add(listener);
		return () => void this.listeners.delete(listener);
	}

	/** The account's other devices with a device key, as last seen on the link. */
	peerDevices(): PeerDevice[] {
		const self = this.link.self;
		return this.link
			.devices()
			.filter((d) => !!d.publicKey && d.id !== self)
			.map((d) => ({ id: d.id, name: d.name || d.clientName || "", online: d.online === true, open: d.open === true }));
	}

	/** How many E2E sessions have been set up with that device since this hub started. */
	peerEpoch(id: string): number {
		return this.epochs.get(id) ?? 0;
	}

	/** Drops the E2E session with that device (it stopped answering); the next request handshakes again. */
	resetSession(id: string): void {
		this.dropPeer(id);
	}

	/** At most one change per SERVING_CHANGE_MS for the serving register: the first at once, the rest folded into one after. */
	private servingChanged(): void {
		if (this.servingTimer) {
			this.servingPending = true;
			return;
		}
		this.changed();
		const tick = (): void => {
			if (!this.servingPending) return void (this.servingTimer = undefined);
			this.servingPending = false;
			this.changed();
			this.servingTimer = setTimeout(tick, SERVING_CHANGE_MS);
			this.servingTimer.unref?.();
		};
		this.servingTimer = setTimeout(tick, SERVING_CHANGE_MS);
		this.servingTimer.unref?.();
	}

	private changed(): void {
		this.opts.onChanged();
		this.notify({ type: "changed" });
	}

	private notify(e: HubEvent): void {
		for (const l of [...this.listeners]) {
			try {
				l(e);
			} catch (err) {
				this.opts.log?.(`[devices] a hub listener failed: ${String(err)}`);
			}
		}
	}

	/** Adds a method other devices may call; the returned function removes it. */
	register(method: string, def: PeerMethod): () => void {
		this.methods.set(method, def);
		return () => {
			if (this.methods.get(method) === def) this.methods.delete(method);
		};
	}

	/** Records work running for another device; the returned function removes it once the work ends by itself. */
	serve(entry: InboundSession): () => void {
		const id = ++this.inboundSeq;
		this.inbound.set(id, { ...entry, since: entry.since ?? Date.now() });
		this.servingChanged();
		return () => {
			if (this.inbound.delete(id)) this.servingChanged();
		};
	}

	async state(): Promise<DevicesState> {
		const signedIn = await this.opts.signedIn();
		const self = this.link.self;
		return {
			signedIn,
			connected: signedIn && this.link.connected,
			...(signedIn && self ? { self } : {}),
			open: this.opts.isOpen(),
			// Sessions without a device key (the Center web portal) can never join the link, so they are not devices here.
			devices: signedIn ? this.link.devices().filter((d) => !!d.publicKey).map((d) => toInfo(d, self)) : [],
			serving: this.servingInfo(),
		};
	}

	private servingInfo(): ServingInfo[] {
		const by = new Map<string, ServingInfo>();
		for (const e of this.inbound.values()) {
			const cur = by.get(e.deviceId);
			if (!cur) {
				const d = this.link.device(e.deviceId);
				by.set(e.deviceId, { deviceId: e.deviceId, deviceName: d ? d.name || d.clientName || "" : "", sessions: 1, since: e.since, models: [...new Set(e.models)] });
				continue;
			}
			by.set(e.deviceId, { ...cur, sessions: cur.sessions + 1, since: Math.min(cur.since, e.since), models: [...new Set([...cur.models, ...e.models])] });
		}
		return [...by.values()];
	}

	/** Round trip to another device: a full E2E handshake when there is no session yet, then one inner ping. */
	async ping(id: string): Promise<{ ms: number }> {
		try {
			const rpc = await this.ensure(id);
			const started = performance.now();
			await rpc.request("ping", {});
			return { ms: Math.max(0, Math.round(performance.now() - started)) };
		} catch (err) {
			throw toAppError(err);
		}
	}

	/** Calls a method on another device over the encrypted session (steps 2 and 3). Fails with a PeerRpcError. */
	async request(id: string, method: string, params: unknown, options?: RequestOptions): Promise<unknown> {
		const rpc = await this.ensure(id);
		return rpc.request(method, params, options);
	}

	/** Ends everything this machine runs for that device and drops the encrypted session with it. */
	disconnect(id: string): void {
		for (const [key, e] of [...this.inbound]) {
			if (e.deviceId !== id) continue;
			this.inbound.delete(key);
			try {
				e.end();
			} catch (err) {
				this.opts.log?.(`[devices] ending a session for ${id} failed: ${String(err)}`);
			}
		}
		this.dropPeer(id);
		this.changed();
	}

	// ---------- E2E sessions ----------

	private ensure(id: string): Promise<PeerRpc> {
		const existing = this.peers.get(id)?.rpc;
		if (existing) return Promise.resolve(existing);
		const creds = this.creds;
		const self = this.link.self;
		if (!creds || !self || !this.link.connected) return Promise.reject(new PeerRpcError(creds ? "device_offline" : "signed_out"));
		if (id === self) return Promise.reject(new PeerRpcError("unknown_device"));
		const device = this.link.device(id);
		if (!device) return Promise.reject(new PeerRpcError("unknown_device"));
		if (!device.online || !device.publicKey) return Promise.reject(new PeerRpcError("device_offline"));
		const peer = this.peers.get(id) ?? this.addPeer(id, device.publicKey);
		const waiting = new Promise<PeerRpc>((resolve, reject) => peer.waiters.push({ resolve, reject }));
		if (!peer.init) {
			const init = initiate(creds.key, self, id, this.opts.appVersion);
			peer.init = init;
			peer.initTimer = setTimeout(() => {
				if (peer.init !== init) return;
				peer.init = undefined;
				peer.initTimer = undefined;
				this.failWaiters(peer, new PeerRpcError("handshake_timeout"));
			}, this.opts.handshakeTimeoutMs ?? HANDSHAKE_TIMEOUT_MS);
			peer.initTimer.unref?.();
			if (!this.link.relay(id, JSON.stringify(init.frame))) this.dropPeer(id);
		}
		return waiting;
	}

	/** Peer entries are only made for a handshake this device starts or an hs1 that verified. */
	private addPeer(id: string, publicKey: string): Peer {
		const p: Peer = { publicKey, waiters: [] };
		this.peers.set(id, p);
		return p;
	}

	private onRelay(from: string, data: string): void {
		const frame = parseE2EFrame(data);
		const creds = this.creds;
		const self = this.link.self;
		const publicKey = this.link.device(from)?.publicKey;
		if (!frame || !creds || !self || !publicKey || from === self) return;
		switch (frame.k) {
			case "msg":
				return this.onMsg(from, frame, creds.key, self);
			case "rst":
				// The peer holds no session for us (it restarted, or dropped it): ours is dead, the next request handshakes again.
				if (this.peers.get(from)?.session && verifyRst(publicKey, from, self, frame)) this.dropPeer(from);
				return;
			case "hs1":
				return this.onHs1(from, frame, creds.key, self, publicKey);
			case "hs2": {
				const peer = this.peers.get(from);
				if (!peer?.init) return;
				const session = complete(peer.init, publicKey, frame);
				if (session) this.establish(from, peer, session);
				return;
			}
		}
	}

	private onMsg(from: string, frame: MsgFrame, key: LinkCredentials["key"], self: string): void {
		const peer = this.peers.get(from);
		const text = peer?.session?.decrypt(frame);
		if (peer && text !== undefined) return peer.rpc?.receive(text);
		// The first message under a session answered while an older one was live: the peer really moved to it.
		const pendingText = peer?.pending?.decrypt(frame);
		if (peer?.pending && pendingText !== undefined) return this.establish(from, peer, peer.pending).receive(pendingText);
		this.sendRst(from, key, self);
	}

	private onHs1(from: string, frame: Hs1Frame, key: LinkCredentials["key"], self: string, publicKey: string): void {
		const existing = this.peers.get(from);
		// Both sides started at once: the lower id keeps its own handshake and the other answers it.
		if (existing?.init && self < from) return;
		const now = Date.now();
		for (const [eph, until] of this.seenEph) if (until <= now) this.seenEph.delete(eph);
		if (this.seenEph.has(frame.eph)) return;
		const answer = respond(key, self, from, publicKey, frame, this.opts.appVersion);
		if (!answer) return;
		this.seenEph.set(frame.eph, now + SEEN_EPH_MS);
		const peer = existing ?? this.addPeer(from, publicKey);
		// A live session is not torn down by an hs1 alone (it may be replayed): the new one waits for its first message.
		if (peer.session) peer.pending = answer.session;
		else this.establish(from, peer, answer.session);
		this.link.relay(from, JSON.stringify(answer.frame));
	}

	private sendRst(to: string, key: LinkCredentials["key"], self: string): void {
		const now = Date.now();
		const last = this.lastRst.get(to);
		if (last !== undefined && now - last < RST_INTERVAL_MS) return;
		this.lastRst.set(to, now);
		this.link.relay(to, JSON.stringify(makeRst(key, self, to)));
	}

	/** A new session replaces any old one: requests made under the old one can no longer be answered. */
	private establish(id: string, peer: Peer, session: E2ESession): PeerRpc {
		peer.rpc?.close("device_offline");
		if (peer.initTimer) clearTimeout(peer.initTimer);
		peer.init = undefined;
		peer.initTimer = undefined;
		peer.pending = undefined;
		peer.session = session;
		peer.establishedAt = Date.now();
		const rpc: PeerRpc = new PeerRpc({
			peerId: id,
			send: (text) => {
				if (peer.session === session) this.link.relay(id, JSON.stringify(session.encrypt(text)));
			},
			methods: () => this.methods,
			isOpen: this.opts.isOpen,
			// No answer in time: the session is probably dead on the other side, so the next request handshakes again.
			onTimeout: () => {
				if (this.peers.get(id) === peer && peer.rpc === rpc) this.dropPeer(id);
			},
			...(this.opts.log ? { log: this.opts.log } : {}),
			...(this.opts.rpcTimeoutMs ? { timeoutMs: this.opts.rpcTimeoutMs } : {}),
		});
		peer.rpc = rpc;
		this.epochs.set(id, (this.epochs.get(id) ?? 0) + 1);
		for (const w of peer.waiters.splice(0)) w.resolve(rpc);
		this.notify({ type: "established", id });
		return rpc;
	}

	private failWaiters(peer: Peer, err: Error): void {
		for (const w of peer.waiters.splice(0)) w.reject(err);
	}

	/** The peer went away (offline, revoked, undeliverable, link lost): its session ends and everything waiting fails. */
	private dropPeer(id: string): void {
		const peer = this.peers.get(id);
		if (!peer) return;
		this.peers.delete(id);
		if (peer.initTimer) clearTimeout(peer.initTimer);
		peer.rpc?.close("device_offline");
		this.failWaiters(peer, new PeerRpcError("device_offline"));
	}
}
