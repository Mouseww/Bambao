import { describe, expect, it } from "vitest";
import { bambaoDownloadBase, DEFAULT_GITHUB_MIRRORS, githubMirrors, withMirrors } from "../src/mirrors.ts";

describe("bambao download base", () => {
	it("defaults to the Center's /downloads", () => {
		expect(bambaoDownloadBase({})).toBe("https://bambao.us.goldras.edu.kg/downloads");
	});

	it("follows BAMBAO_CENTER_URL, and BAMBAO_DOWNLOAD_URL wins over it", () => {
		expect(bambaoDownloadBase({ BAMBAO_CENTER_URL: "https://c.example/" })).toBe("https://c.example/downloads");
		expect(bambaoDownloadBase({ BAMBAO_CENTER_URL: "https://c.example", BAMBAO_DOWNLOAD_URL: "https://cdn.example/x/" })).toBe("https://cdn.example/x");
	});
});

describe("github mirrors", () => {
	it("uses the defaults when the env var is unset", () => {
		expect(githubMirrors({})).toEqual([...DEFAULT_GITHUB_MIRRORS]);
	});

	it("takes a comma-separated override, trimming slashes and dropping junk", () => {
		expect(githubMirrors({ BAMBAO_GITHUB_MIRRORS: " https://a.example/ , nonsense, http://b.example " })).toEqual(["https://a.example", "http://b.example"]);
	});

	it("can be turned off", () => {
		expect(githubMirrors({ BAMBAO_GITHUB_MIRRORS: "off" })).toEqual([]);
	});

	it("tries the official URL first, then each mirror", () => {
		const url = "https://github.com/fatedier/frp/releases/download/v1/x.zip";
		expect(withMirrors(url, ["https://m1.example", "https://m2.example"])).toEqual([url, `https://m1.example/${url}`, `https://m2.example/${url}`]);
	});

	it("leaves non-GitHub URLs alone", () => {
		expect(withMirrors("https://example.com/a", ["https://m1.example"])).toEqual(["https://example.com/a"]);
	});
});

describe("frp checksums", () => {
	it("pins every archive frpAsset can ask for", async () => {
		const { FRP_SHA256, frpAsset } = await import("../src/fixed-tunnel.ts");
		for (const platform of ["win32", "linux", "darwin"] as const) {
			for (const arch of ["x64", "arm64"]) {
				const asset = frpAsset(platform, arch);
				expect(asset && FRP_SHA256[asset], `${platform}/${arch}`).toMatch(/^[0-9a-f]{64}$/);
			}
		}
	});
});
