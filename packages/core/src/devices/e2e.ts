// End-to-end encryption between two of the user's own devices, relayed blind through the Center
// (docs/own-device-models-phase1.md §2). Each side signs a one-off X25519 key with its device key (Ed25519, registered
// with the Center at sign-in), both derive per-direction AES-256-GCM keys, and every message carries a strictly rising
// counter so a replayed or reordered frame is dropped. node:crypto only.
import { createCipheriv, createDecipheriv, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, type KeyObject } from "node:crypto";
import { signBytes, verifyBytes, type DeviceKey } from "../center-device-key.ts";

export const E2E_VERSION = "bambao-e2e/v1";
/** Allowed clock difference for a handshake, in seconds. */
export const E2E_SKEW_S = 120;
const TAG_BYTES = 16;

export interface Hs1Frame {
	k: "hs1";
	/** One-off X25519 public key, raw 32 bytes, base64url. */
	eph: string;
	/** Epoch seconds. */
	ts: number;
	/** Sender's Bambao version. */
	v: string;
	sig: string;
}
export interface Hs2Frame {
	k: "hs2";
	eph: string;
	ts: number;
	v: string;
	sig: string;
}
export interface MsgFrame {
	k: "msg";
	n: number;
	ct: string;
}
/**
 * Plaintext "I hold no session for you": sent in answer to a msg that has no session or does not decrypt, so the peer
 * drops its stale session and handshakes again. Signed with the device key over `rstPayload(from, to, ts)`.
 */
export interface RstFrame {
	k: "rst";
	ts: number;
	sig: string;
}
export type E2EFrame = Hs1Frame | Hs2Frame | MsgFrame | RstFrame;

export function hs1Payload(from: string, to: string, eph: string, ts: number): string {
	return `${E2E_VERSION}\nhs1\n${from}\n${to}\n${eph}\n${ts}`;
}

/** Binds the initiator's one-off key (`ephA`) so an answer cannot be replayed against another handshake. */
export function hs2Payload(from: string, to: string, ephB: string, ephA: string, ts: number): string {
	return `${E2E_VERSION}\nhs2\n${from}\n${to}\n${ephB}\n${ephA}\n${ts}`;
}

export function rstPayload(from: string, to: string, ts: number): string {
	return `${E2E_VERSION}\nrst\n${from}\n${to}\n${ts}`;
}

/** Parses a relayed payload into an E2E frame; undefined for anything malformed. */
export function parseE2EFrame(data: string): E2EFrame | undefined {
	let raw: unknown;
	try {
		raw = JSON.parse(data);
	} catch {
		return undefined;
	}
	if (!raw || typeof raw !== "object") return undefined;
	const f = raw as Record<string, unknown>;
	if (f.k === "msg") return Number.isSafeInteger(f.n) && (f.n as number) >= 0 && typeof f.ct === "string" ? { k: "msg", n: f.n as number, ct: f.ct } : undefined;
	if (f.k === "rst") return Number.isInteger(f.ts) && typeof f.sig === "string" ? { k: "rst", ts: f.ts as number, sig: f.sig } : undefined;
	if ((f.k === "hs1" || f.k === "hs2") && typeof f.eph === "string" && Number.isInteger(f.ts) && typeof f.v === "string" && typeof f.sig === "string") {
		return { k: f.k, eph: f.eph, ts: f.ts as number, v: f.v, sig: f.sig };
	}
	return undefined;
}

const nowSeconds = (): number => Math.floor(Date.now() / 1000);

function newEphemeral(): { priv: KeyObject; pub: string } {
	const { publicKey, privateKey } = generateKeyPairSync("x25519");
	return { priv: privateKey, pub: publicKey.export({ format: "jwk" }).x as string };
}

/** Raw 32-byte X25519 key as a KeyObject; undefined when it is not one. */
function importEphemeral(eph: string): KeyObject | undefined {
	try {
		if (Buffer.from(eph, "base64url").length !== 32) return undefined;
		return createPublicKey({ key: { kty: "OKP", crv: "X25519", x: eph }, format: "jwk" });
	} catch {
		return undefined;
	}
}

const fresh = (ts: number, now: number): boolean => Math.abs(now - ts) <= E2E_SKEW_S;

/**
 * Splits the shared secret into the initiator->responder key (first 32 bytes) and the reverse one. Undefined when the
 * exchange fails, e.g. for a low-order peer key (all zeros), which node:crypto refuses with an exception.
 */
function deriveKeys(priv: KeyObject, peerEph: KeyObject, ephA: string, ephB: string, initiator: string, responder: string): { aToB: Buffer; bToA: Buffer } | undefined {
	try {
		const shared = diffieHellman({ privateKey: priv, publicKey: peerEph });
		const salt = Buffer.concat([Buffer.from(ephA, "base64url"), Buffer.from(ephB, "base64url")]);
		const okm = Buffer.from(hkdfSync("sha256", shared, salt, `${E2E_VERSION} ${initiator} ${responder}`, 64));
		return { aToB: okm.subarray(0, 32), bToA: okm.subarray(32, 64) };
	} catch {
		return undefined;
	}
}

function iv(n: number): Buffer {
	const out = Buffer.alloc(12);
	out.writeBigUInt64BE(BigInt(n), 4);
	return out;
}

/** Encrypts one message with counter `n`. */
export function seal(key: Buffer, n: number, plaintext: string): MsgFrame {
	const c = createCipheriv("aes-256-gcm", key, iv(n));
	c.setAAD(Buffer.from(`${E2E_VERSION} ${n}`));
	const body = Buffer.concat([c.update(plaintext, "utf8"), c.final(), c.getAuthTag()]);
	return { k: "msg", n, ct: body.toString("base64url") };
}

/** Decrypts one message; undefined when it was tampered with or was sealed under another key or counter. */
export function unseal(key: Buffer, frame: MsgFrame): string | undefined {
	try {
		const body = Buffer.from(frame.ct, "base64url");
		if (body.length < TAG_BYTES) return undefined;
		const d = createDecipheriv("aes-256-gcm", key, iv(frame.n));
		d.setAAD(Buffer.from(`${E2E_VERSION} ${frame.n}`));
		d.setAuthTag(body.subarray(body.length - TAG_BYTES));
		return Buffer.concat([d.update(body.subarray(0, body.length - TAG_BYTES)), d.final()]).toString("utf8");
	} catch {
		return undefined;
	}
}

/** An established channel with one peer: its own send counter, and the last counter accepted from the peer. */
export class E2ESession {
	readonly peerVersion: string;
	private readonly sendKey: Buffer;
	private readonly recvKey: Buffer;
	private sendN = 0;
	private lastRecv = -1;

	constructor(sendKey: Buffer, recvKey: Buffer, peerVersion: string) {
		this.sendKey = sendKey;
		this.recvKey = recvKey;
		this.peerVersion = peerVersion;
	}

	encrypt(plaintext: string): MsgFrame {
		return seal(this.sendKey, this.sendN++, plaintext);
	}

	/** Undefined for a forged, damaged, replayed or out-of-order frame. */
	decrypt(frame: MsgFrame): string | undefined {
		if (frame.n <= this.lastRecv) return undefined;
		const text = unseal(this.recvKey, frame);
		if (text === undefined) return undefined;
		this.lastRecv = frame.n;
		return text;
	}
}

/** A handshake this device started and is waiting to have answered. */
export interface Initiation {
	readonly frame: Hs1Frame;
	readonly self: string;
	readonly peer: string;
	readonly priv: KeyObject;
}

export function initiate(key: DeviceKey, self: string, peer: string, version: string, now = nowSeconds()): Initiation {
	const eph = newEphemeral();
	const sig = signBytes(key, hs1Payload(self, peer, eph.pub, now));
	return { frame: { k: "hs1", eph: eph.pub, ts: now, v: version, sig }, self, peer, priv: eph.priv };
}

/**
 * Answers a peer's hs1 after checking it was signed by `peerPublicKey` (the key the Center lists for that device), for
 * this device, recently. Undefined when any of that fails.
 */
export function respond(key: DeviceKey, self: string, peer: string, peerPublicKey: string, hs1: Hs1Frame, version: string, now = nowSeconds()): { frame: Hs2Frame; session: E2ESession } | undefined {
	if (!fresh(hs1.ts, now)) return undefined;
	if (!verifyBytes(peerPublicKey, hs1Payload(peer, self, hs1.eph, hs1.ts), hs1.sig)) return undefined;
	const peerEph = importEphemeral(hs1.eph);
	if (!peerEph) return undefined;
	const eph = newEphemeral();
	const keys = deriveKeys(eph.priv, peerEph, hs1.eph, eph.pub, peer, self);
	if (!keys) return undefined;
	const sig = signBytes(key, hs2Payload(self, peer, eph.pub, hs1.eph, now));
	return { frame: { k: "hs2", eph: eph.pub, ts: now, v: version, sig }, session: new E2ESession(keys.bToA, keys.aToB, hs1.v) };
}

/** Completes a handshake this device started; undefined when the answer is not the peer's answer to this very hs1. */
export function complete(init: Initiation, peerPublicKey: string, hs2: Hs2Frame, now = nowSeconds()): E2ESession | undefined {
	if (!fresh(hs2.ts, now)) return undefined;
	if (!verifyBytes(peerPublicKey, hs2Payload(init.peer, init.self, hs2.eph, init.frame.eph, hs2.ts), hs2.sig)) return undefined;
	const peerEph = importEphemeral(hs2.eph);
	if (!peerEph) return undefined;
	const keys = deriveKeys(init.priv, peerEph, init.frame.eph, hs2.eph, init.self, init.peer);
	if (!keys) return undefined;
	return new E2ESession(keys.aToB, keys.bToA, hs2.v);
}

/** Tells `peer` this device holds no session for it. */
export function makeRst(key: DeviceKey, self: string, peer: string, now = nowSeconds()): RstFrame {
	return { k: "rst", ts: now, sig: signBytes(key, rstPayload(self, peer, now)) };
}

/** Whether `rst` was signed by `fromPublicKey` (the key the Center lists for `from`), for `to`, recently. */
export function verifyRst(fromPublicKey: string, from: string, to: string, rst: RstFrame, now = nowSeconds()): boolean {
	return fresh(rst.ts, now) && verifyBytes(fromPublicKey, rstPayload(from, to, rst.ts), rst.sig);
}
