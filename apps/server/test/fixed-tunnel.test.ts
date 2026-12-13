import { describe, expect, it } from "vitest";
import { frpAsset, frpcConfig } from "../src/fixed-tunnel.ts";

describe("fixed tunnel", () => {
	it("writes an http proxy on the account subdomain with the token in metadata", () => {
		const toml = frpcConfig({ serverAddr: "frp.example.com", serverPort: 7000, subdomain: "k3x9p2qa", host: "k3x9p2qa.example.com", token: 't"k' }, 3000);
		expect(toml).toContain('serverAddr = "frp.example.com"');
		expect(toml).toContain("serverPort = 7000");
		expect(toml).toContain('metadatas.token = "t\\"k"');
		expect(toml).toContain('type = "http"');
		expect(toml).toContain("localPort = 3000");
		expect(toml).toContain('subdomain = "k3x9p2qa"');
		// frps requires proxy names to be unique server-wide, so the name must be per account.
		expect(toml).toContain('name = "bambao-k3x9p2qa"');
		expect(toml).not.toContain("customDomains");
	});

	it("picks the frp release for each platform", () => {
		expect(frpAsset("win32", "x64")).toBe("frp_0.61.1_windows_amd64.zip");
		expect(frpAsset("linux", "arm64")).toBe("frp_0.61.1_linux_arm64.tar.gz");
		expect(frpAsset("darwin", "arm64")).toBe("frp_0.61.1_darwin_arm64.tar.gz");
		expect(frpAsset("freebsd", "x64")).toBeNull();
	});
});
