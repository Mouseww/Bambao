// Per-install Ed25519 identity for the Bambao Center gateway handshake (BamBao.Center docs/integration.md §4.0).
// The public key is registered with the account at sign-in; the private key stays in center.json (owner-only) and signs
// each handshake. This replaces a shared build secret: nothing secret is baked into any build or image.
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from "node:crypto";

export interface DeviceKey {
	/** SPKI DER, base64url. Sent to the Center at sign-in. */
	publicKey: string;
	/** PKCS#8 DER, base64url. Never leaves this machine. */
	privateKey: string;
}

export function generateDeviceKey(): DeviceKey {
	const { publicKey, privateKey } = generateKeyPairSync("ed25519");
	return {
		publicKey: publicKey.export({ type: "spki", format: "der" }).toString("base64url"),
		privateKey: privateKey.export({ type: "pkcs8", format: "der" }).toString("base64url"),
	};
}

/** True when the stored pair is intact and the halves belong together; a damaged file must not break sign-in. */
export function isUsableDeviceKey(key: Partial<DeviceKey> | undefined): key is DeviceKey {
	if (!key?.publicKey || !key.privateKey) return false;
	try {
		const priv = createPrivateKey({ key: Buffer.from(key.privateKey, "base64url"), format: "der", type: "pkcs8" });
		const derived = createPublicKey(priv).export({ type: "spki", format: "der" }).toString("base64url");
		return derived === key.publicKey;
	} catch {
		return false;
	}
}

/** What the device signs at the handshake. Must match the Center's `deviceSigPayload`. */
export function handshakePayload(sessionId: string, ts: number): string {
	return `bambao-handshake/v1\n${sessionId}\n${ts}`;
}

export function signHandshake(key: DeviceKey, sessionId: string, ts: number): string {
	return signBytes(key, handshakePayload(sessionId, ts));
}

/** Ed25519 signature (base64url) of `bytes` (a string is signed as its UTF-8 bytes) with the device's private key. */
export function signBytes(key: DeviceKey, bytes: Uint8Array | string): string {
	const priv = createPrivateKey({ key: Buffer.from(key.privateKey, "base64url"), format: "der", type: "pkcs8" });
	return sign(null, typeof bytes === "string" ? Buffer.from(bytes, "utf8") : bytes, priv).toString("base64url");
}

/** Checks a signature made by `signBytes` against a device's public key (SPKI DER, base64url). False on any malformed input. */
export function verifyBytes(publicKey: string, bytes: Uint8Array | string, sig: string): boolean {
	try {
		const pub = createPublicKey({ key: Buffer.from(publicKey, "base64url"), format: "der", type: "spki" });
		return verify(null, typeof bytes === "string" ? Buffer.from(bytes, "utf8") : bytes, pub, Buffer.from(sig, "base64url"));
	} catch {
		return false;
	}
}

/** What the device signs in the `hello` of the Center device link (/api/v1/devices/link). */
export function linkPayload(sessionId: string, ts: number): string {
	return `bambao-link/v1\n${sessionId}\n${ts}`;
}

/** The `sid` claim of an access token (a JWT). Unverified on purpose: it is our own token and only names the session to sign for. */
export function sessionIdFromJwt(token: string): string | undefined {
	try {
		const claims = JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8")) as { sid?: unknown };
		return typeof claims.sid === "string" && claims.sid ? claims.sid : undefined;
	} catch {
		return undefined;
	}
}
