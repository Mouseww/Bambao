import { describe, expect, it } from "vitest";
import { generateDeviceKey, signBytes } from "../src/center-device-key.ts";
import { complete, E2E_SKEW_S, hs1Payload, hs2Payload, initiate, makeRst, parseE2EFrame, respond, rstPayload, seal, unseal, verifyRst } from "../src/devices/e2e.ts";

const A = "aaaa-sid";
const B = "bbbb-sid";
const C = "cccc-sid";
const keyA = generateDeviceKey();
const keyB = generateDeviceKey();
const keyC = generateDeviceKey();

function pair() {
	const init = initiate(keyA, A, B, "1.0.0");
	const answer = respond(keyB, B, A, keyA.publicKey, init.frame, "2.0.0");
	if (!answer) throw new Error("respond failed");
	const sessionA = complete(init, keyB.publicKey, answer.frame);
	if (!sessionA) throw new Error("complete failed");
	return { init, answer, sessionA, sessionB: answer.session };
}

describe("e2e handshake", () => {
	it("derives matching keys in both directions and carries the versions", () => {
		const { sessionA, sessionB, init } = pair();
		expect(init.frame.eph).toMatch(/^[A-Za-z0-9_-]{43}$/);
		expect(Buffer.from(init.frame.eph, "base64url").length).toBe(32);
		expect(sessionA.peerVersion).toBe("2.0.0");
		expect(sessionB.peerVersion).toBe("1.0.0");
		expect(sessionB.decrypt(sessionA.encrypt("hello B"))).toBe("hello B");
		expect(sessionA.decrypt(sessionB.encrypt("hello A"))).toBe("hello A");
		expect(sessionB.decrypt(sessionA.encrypt("ünïcødé ✓"))).toBe("ünïcødé ✓");
	});

	it("each direction has its own key: a frame sent by A cannot be read back as from B", () => {
		const { sessionA } = pair();
		const other = pair().sessionA;
		const f = sessionA.encrypt("x");
		expect(other.decrypt(f)).toBeUndefined();
	});

	it("rejects an hs1 signed by another device (the signing key does not match the listed one)", () => {
		const forged = initiate(keyC, A, B, "1");
		expect(respond(keyB, B, A, keyA.publicKey, forged.frame, "2")).toBeUndefined();
	});

	it("rejects an hs1 meant for someone else, or claiming another sender", () => {
		const toC = initiate(keyA, A, C, "1");
		expect(respond(keyB, B, A, keyA.publicKey, toC.frame, "2")).toBeUndefined();
		// C replays A's hs1 to B as if it came from C.
		const init = initiate(keyA, A, B, "1");
		expect(respond(keyB, B, C, keyC.publicKey, init.frame, "2")).toBeUndefined();
	});

	it("rejects a stale hs1 and a stale hs2", () => {
		const now = Math.floor(Date.now() / 1000);
		const old = initiate(keyA, A, B, "1", now - E2E_SKEW_S - 5);
		expect(respond(keyB, B, A, keyA.publicKey, old.frame, "2", now)).toBeUndefined();
		const init = initiate(keyA, A, B, "1", now - E2E_SKEW_S - 5);
		const answer = respond(keyB, B, A, keyA.publicKey, init.frame, "2", now - E2E_SKEW_S - 5);
		expect(answer).toBeDefined();
		expect(complete(init, keyB.publicKey, answer!.frame, now)).toBeUndefined();
	});

	it("binds hs2 to the initiator's one-off key: an answer to another hs1 is refused", () => {
		const first = initiate(keyA, A, B, "1");
		const second = initiate(keyA, A, B, "1");
		const answerToFirst = respond(keyB, B, A, keyA.publicKey, first.frame, "2");
		expect(complete(second, keyB.publicKey, answerToFirst!.frame)).toBeUndefined();
		expect(complete(first, keyC.publicKey, answerToFirst!.frame)).toBeUndefined();
	});

	it("fails cleanly (no throw) on a low-order one-off key such as all zeros", () => {
		const now = Math.floor(Date.now() / 1000);
		const zero = Buffer.alloc(32).toString("base64url");
		const hs1 = { k: "hs1" as const, eph: zero, ts: now, v: "1", sig: signBytes(keyA, hs1Payload(A, B, zero, now)) };
		expect(() => respond(keyB, B, A, keyA.publicKey, hs1, "2", now)).not.toThrow();
		expect(respond(keyB, B, A, keyA.publicKey, hs1, "2", now)).toBeUndefined();
		const init = initiate(keyA, A, B, "1", now);
		const hs2 = { k: "hs2" as const, eph: zero, ts: now, v: "2", sig: signBytes(keyB, hs2Payload(B, A, zero, init.frame.eph, now)) };
		expect(() => complete(init, keyB.publicKey, hs2, now)).not.toThrow();
		expect(complete(init, keyB.publicKey, hs2, now)).toBeUndefined();
	});

	it("signs exactly the documented hs1 string", () => {
		const init = initiate(keyA, A, B, "1", 1700000000);
		expect(hs1Payload(A, B, init.frame.eph, 1700000000)).toBe(`bambao-e2e/v1\nhs1\n${A}\n${B}\n${init.frame.eph}\n1700000000`);
	});
});

describe("e2e reset", () => {
	it("signs the documented rst string and verifies it only for that sender, receiver and time window", () => {
		const now = Math.floor(Date.now() / 1000);
		const rst = makeRst(keyB, B, A, now);
		expect(rst).toMatchObject({ k: "rst", ts: now });
		expect(rstPayload(B, A, now)).toBe(`bambao-e2e/v1\nrst\n${B}\n${A}\n${now}`);
		expect(verifyRst(keyB.publicKey, B, A, rst, now)).toBe(true);
		expect(verifyRst(keyC.publicKey, B, A, rst, now)).toBe(false);
		expect(verifyRst(keyB.publicKey, B, C, rst, now)).toBe(false);
		expect(verifyRst(keyB.publicKey, B, A, rst, now + E2E_SKEW_S + 5)).toBe(false);
		expect(parseE2EFrame(JSON.stringify(rst))).toEqual(rst);
		expect(parseE2EFrame(JSON.stringify({ k: "rst", ts: 1.5, sig: "s" }))).toBeUndefined();
	});
});

describe("e2e messages", () => {
	it("drops a tampered frame", () => {
		const { sessionA, sessionB } = pair();
		const f = sessionA.encrypt("secret");
		const ct = Buffer.from(f.ct, "base64url");
		ct[0] = (ct[0] ?? 0) ^ 1;
		expect(sessionB.decrypt({ ...f, ct: ct.toString("base64url") })).toBeUndefined();
		// Moving a frame to another counter breaks the IV and the AAD.
		expect(sessionB.decrypt({ ...f, n: f.n + 5 })).toBeUndefined();
		// The genuine frame still opens afterwards.
		expect(sessionB.decrypt(f)).toBe("secret");
	});

	it("drops a replayed or older frame", () => {
		const { sessionA, sessionB } = pair();
		const f0 = sessionA.encrypt("0");
		const f1 = sessionA.encrypt("1");
		expect(f0.n).toBe(0);
		expect(f1.n).toBe(1);
		expect(sessionB.decrypt(f1)).toBe("1");
		expect(sessionB.decrypt(f1)).toBeUndefined();
		expect(sessionB.decrypt(f0)).toBeUndefined();
	});

	it("uses the documented IV and AAD layout", () => {
		const key = Buffer.alloc(32, 7);
		const f = seal(key, 3, "abc");
		expect(Buffer.from(f.ct, "base64url").length).toBe(3 + 16);
		expect(unseal(key, f)).toBe("abc");
		expect(unseal(Buffer.alloc(32, 8), f)).toBeUndefined();
	});

	it("parses only well-formed frames", () => {
		expect(parseE2EFrame("nope")).toBeUndefined();
		expect(parseE2EFrame(JSON.stringify({ k: "msg", n: -1, ct: "x" }))).toBeUndefined();
		expect(parseE2EFrame(JSON.stringify({ k: "hs1", eph: "e", ts: 1.5, v: "1", sig: "s" }))).toBeUndefined();
		expect(parseE2EFrame(JSON.stringify({ k: "msg", n: 2, ct: "x" }))).toEqual({ k: "msg", n: 2, ct: "x" });
	});
});
