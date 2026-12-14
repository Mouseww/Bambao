import { describe, expect, it } from "vitest";
import { isPrivateHost, pickPeerBase, type ReachInfo } from "../src/peer-address.ts";

const info = (over: Partial<ReachInfo> = {}): ReachInfo => ({ domains: [], lanAddresses: ["192.168.1.20", "10.0.0.5"], lanPort: 7422, localPort: 7421, ...over });

describe("private hosts", () => {
	it("tells local networks from the internet", () => {
		for (const h of ["192.168.1.9", "10.1.2.3", "172.16.0.1", "172.31.255.1", "169.254.1.1", "127.0.0.1", "localhost", "nas.local"]) expect(isPrivateHost(h)).toBe(true);
		for (const h of ["8.8.8.8", "172.32.0.1", "172.15.0.1", "example.com", "naer.fhcollege.com"]) expect(isPrivateHost(h)).toBe(false);
	});
});

describe("which address the other machine should call", () => {
	it("uses the LAN address on the same /24 when the other machine is on the LAN, no tunnel needed", () => {
		expect(pickPeerBase(info(), "http://192.168.1.50:7422")).toBe("http://192.168.1.20:7422");
		expect(pickPeerBase(info(), "http://10.0.0.77:7422")).toBe("http://10.0.0.5:7422");
	});
	it("falls back to the first LAN address when none shares the subnet", () => {
		expect(pickPeerBase(info(), "http://172.20.0.9:7422")).toBe("http://192.168.1.20:7422");
	});
	it("uses the local port when both Bambaos are on the same machine", () => {
		expect(pickPeerBase(info(), "http://127.0.0.1:7500")).toBe("http://127.0.0.1:7421");
	});
	it("a LAN peer with no LAN access on this side falls back to the tunnel, else nothing", () => {
		expect(pickPeerBase(info({ lanAddresses: [], tunnelUrl: "https://t.example.com/" }), "http://192.168.1.50:7422")).toBe("https://t.example.com");
		expect(pickPeerBase(info({ lanAddresses: [] }), "http://192.168.1.50:7422")).toBeUndefined();
	});
	it("a peer on the internet needs the tunnel or a domain; the LAN address would not work", () => {
		expect(pickPeerBase(info({ tunnelUrl: "https://t.example.com" }), "https://naer.fhcollege.com")).toBe("https://t.example.com");
		expect(pickPeerBase(info({ domains: ["*.x.com", "me.x.com"] }), "https://naer.fhcollege.com")).toBe("https://me.x.com");
		expect(pickPeerBase(info(), "https://naer.fhcollege.com")).toBeUndefined();
	});
	it("without a hint prefers the tunnel, then the LAN", () => {
		expect(pickPeerBase(info({ tunnelUrl: "https://t.example.com" }))).toBe("https://t.example.com");
		expect(pickPeerBase(info())).toBe("http://192.168.1.20:7422");
	});
});
