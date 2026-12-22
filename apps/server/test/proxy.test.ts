import { describe, expect, it } from "vitest";
import { detectProxy, mergeNoProxy, parseWindowsProxy } from "../src/proxy.ts";

const reg = (enable: number, server: string, override = "") =>
	[
		"HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings",
		`    ProxyEnable    REG_DWORD    0x${enable}`,
		`    ProxyServer    REG_SZ    ${server}`,
		...(override ? [`    ProxyOverride    REG_SZ    ${override}`] : []),
	].join("\r\n");

describe("proxy detection", () => {
	it("reads an enabled Windows system proxy", () => {
		expect(parseWindowsProxy(reg(1, "127.0.0.1:7890"))).toEqual({ url: "http://127.0.0.1:7890", bypass: [] });
	});

	it("ignores a proxy that is switched off or missing", () => {
		expect(parseWindowsProxy(reg(0, "127.0.0.1:7890"))).toBeUndefined();
		expect(parseWindowsProxy("")).toBeUndefined();
	});

	it("picks the https entry from a per-protocol list and converts the bypass list", () => {
		const out = parseWindowsProxy(reg(1, "http=a:1;https=b:2;socks=c:3", "localhost;*.corp.com;192.168.*;<local>"));
		expect(out).toEqual({ url: "http://b:2", bypass: ["localhost", ".corp.com"] });
		expect(parseWindowsProxy(reg(1, "socks=c:3"))).toBeUndefined();
	});

	it("prefers the environment over the system setting", async () => {
		expect(await detectProxy({ HTTPS_PROXY: "http://p:1" }, "linux")).toEqual({ url: "http://p:1", bypass: [], source: "env" });
		expect(await detectProxy({}, "linux")).toBeUndefined();
	});

	it("keeps existing NO_PROXY entries and adds the loopback hosts once", () => {
		expect(mergeNoProxy("a.com, localhost", ["localhost", "127.0.0.1"])).toBe("a.com,localhost,127.0.0.1");
		expect(mergeNoProxy(undefined, ["localhost"])).toBe("localhost");
	});
});
