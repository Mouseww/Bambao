import type { NetworkStatus, ShareGrantView } from "@bambao/protocol";
import { describe, expect, it } from "vitest";
import { connectedAddress, encodeCredential, expiryFrom, grantState, shareAddresses, shareBlocker, sortGrants } from "../src/lib/share.ts";

/** Same string the core test decodes: the two sides must agree on the format. */
const REFERENCE_CREDENTIAL =
	"bambao-share:eyJ2IjoxLCJ1cmwiOiJodHRwczovL-a1i-ivlS5leGFtcGxlLmNvbSIsInQiOiJwc2hhcmUuMDEyMzQ1Njc4OWFiY2RlZi5BQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBIn0";

const status = (over: Partial<NetworkStatus> = {}): NetworkStatus => ({
	managed: false,
	lan: true,
	port: 7421,
	allowedHosts: [],
	passwordSet: true,
	listening: true,
	addresses: ["192.168.1.5"],
	localPort: 7420,
	canEdit: true,
	tunnel: { state: "off" },
	...over,
}) as NetworkStatus;

const grant = (over: Partial<ShareGrantView> = {}): ShareGrantView => ({
	id: "g",
	label: "a",
	scope: { kind: "workspace", workspaceId: "w" },
	level: "view",
	maxMode: "default",
	status: "active",
	createdAt: 1,
	...over,
});

describe("encodeCredential", () => {
	it("writes the format core decodes, including non-ASCII addresses", () => {
		expect(encodeCredential("https://测试.example.com", `pshare.0123456789abcdef.${"A".repeat(43)}`)).toBe(REFERENCE_CREDENTIAL);
	});
});

describe("share addresses", () => {
	it("orders tunnel, domains, then LAN, and skips wildcard domains", () => {
		const s = status({ tunnel: { state: "on", url: "https://x.trycloudflare.com" }, allowedHosts: ["*.corp.com", "agent.corp.com"] } as Partial<NetworkStatus>);
		expect(shareAddresses(s)).toEqual([
			{ url: "https://x.trycloudflare.com", kind: "tunnel" },
			{ url: "https://agent.corp.com", kind: "domain" },
			{ url: "http://192.168.1.5:7421", kind: "lan" },
		]);
	});

	it("offers the address a remote owner is connected through, after the tunnel and without repeating it", () => {
		const s = status({ tunnel: { state: "on", url: "https://x.trycloudflare.com" }, allowedHosts: ["agent.corp.com"], addresses: ["10.0.0.5"] } as Partial<NetworkStatus>);
		expect(shareAddresses(s, "https://my.example.com").map((a) => a.kind)).toEqual(["tunnel", "current", "domain", "lan"]);
		expect(shareAddresses(s, "https://x.trycloudflare.com").map((a) => a.kind)).toEqual(["tunnel", "domain", "lan"]);
		expect(shareAddresses(s, "https://agent.corp.com").map((a) => a.kind)).toEqual(["tunnel", "current", "lan"]);
		expect(shareAddresses(s, "http://10.0.0.5:7421").map((a) => a.kind)).toEqual(["tunnel", "domain", "lan"]);
	});

	it("shares a server deployment at the address its owner uses", () => {
		const s = status({ managed: true, passwordSet: false, listening: false });
		expect(shareAddresses(s, "https://my.example.com")).toEqual([{ url: "https://my.example.com", kind: "current" }]);
		expect(shareBlocker(s, "https://my.example.com")).toBeUndefined();
	});

	it("knows the connected address only for a remote connection others can use", () => {
		const at = (httpBase: string, local = false) => connectedAddress({ local, target: { httpBase } });
		expect(at("https://my.example.com")).toBe("https://my.example.com");
		expect(at("http://192.168.1.8:7421")).toBe("http://192.168.1.8:7421");
		expect(at("https://my.example.com", true)).toBeUndefined();
		for (const url of ["http://localhost:7420", "http://127.0.0.1:7420", "http://[::1]:7420"]) expect(at(url)).toBeUndefined();
		expect(connectedAddress(null)).toBeUndefined();
	});

	it("offers nothing without a password, under managed listening, or with everything off", () => {
		expect(shareAddresses(status({ passwordSet: false }))).toEqual([]);
		expect(shareBlocker(status({ passwordSet: false }))).toBe("noPassword");
		expect(shareBlocker(status({ managed: true }))).toBe("managed");
		expect(shareBlocker(status({ listening: false }))).toBe("noAddress");
		expect(shareBlocker(null)).toBe("noAddress");
		expect(shareBlocker(status())).toBeUndefined();
	});
});

describe("expiry and state", () => {
	it("turns a choice into a time", () => {
		expect(expiryFrom("never", 0)).toBeUndefined();
		expect(expiryFrom("1d", 0)).toBe(86_400_000);
		expect(expiryFrom("30d", 0)).toBe(30 * 86_400_000);
	});

	it("shows an active grant past its expiry as expired, and sorts revoked ones last", () => {
		expect(grantState(grant({ expiresAt: 10 }), 20)).toBe("expired");
		expect(grantState(grant({ expiresAt: 30 }), 20)).toBe("active");
		expect(grantState(grant({ status: "paused" }), 20)).toBe("paused");
		const list = sortGrants([grant({ id: "old", createdAt: 1 }), grant({ id: "gone", status: "revoked", createdAt: 9 }), grant({ id: "new", createdAt: 5 })]);
		expect(list.map((g) => g.id)).toEqual(["new", "old", "gone"]);
	});
});
