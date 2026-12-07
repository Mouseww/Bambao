import { describe, expect, it } from "vitest";
import { parseSearch, resolveRegistry, searchUrl, suggestName } from "../src/market.ts";
import { parseSpec } from "../src/spec.ts";

const entry = (server: Record<string, unknown>) => ({ server });

describe("mcp market", () => {
	it("builds search urls and validates the registry", () => {
		expect(searchUrl("https://r.example", " git hub ", "abc")).toBe("https://r.example/v0/servers?limit=30&version=latest&search=git+hub&cursor=abc");
		expect(resolveRegistry(undefined)).toBe("https://registry.modelcontextprotocol.io");
		expect(() => resolveRegistry("ftp://x")).toThrow();
	});

	it("derives a valid local name", () => {
		expect(suggestName("io.github.owner/my.server")).toBe("my-server");
		expect(suggestName("com.x/!!!")).toBe("mcp-server");
	});

	it("turns remotes and packages into editor-ready specs that pass validation", () => {
		const page = parseSearch({
			servers: [
				entry({
					name: "com.acme/tool",
					description: "Acme tools",
					version: "1.2.0",
					remotes: [{ type: "streamable-http", url: "https://acme.test/mcp", headers: [{ name: "Authorization", isSecret: true, description: "Bearer key" }] }],
					packages: [
						{ registryType: "npm", identifier: "@acme/tool", version: "1.2.0", transport: { type: "stdio" }, packageArguments: [{ type: "positional", value: "mcp" }], environmentVariables: [{ name: "ACME_KEY", isSecret: true }, { name: "MODE", value: "fast" }] },
						{ registryType: "pypi", identifier: "acme-tool", version: "1.2.0", transport: { type: "stdio" } },
						{ registryType: "oci", identifier: "acme/tool:1.2.0", transport: { type: "stdio" }, environmentVariables: [{ name: "ACME_KEY", isSecret: true }] },
						{ registryType: "nuget", identifier: "Acme.Tool", transport: { type: "stdio" } },
					],
				}),
			],
			metadata: { nextCursor: "next" },
		});
		expect(page.nextCursor).toBe("next");
		const [item] = page.items;
		expect(item?.options.map((o) => o.label)).toEqual(["HTTP", "npx", "uvx", "Docker"]);
		expect(item?.options[0]?.spec).toMatchObject({ type: "http", url: "https://acme.test/mcp", headers: { Authorization: "" }, description: "Acme tools" });
		expect(item?.options[1]?.spec).toMatchObject({ command: "npx", args: ["-y", "@acme/tool@1.2.0", "mcp"], env: { ACME_KEY: "", MODE: "fast" } });
		expect(item?.options[1]?.inputs).toEqual([expect.objectContaining({ key: "ACME_KEY", secret: true, required: true })]);
		expect(item?.options[2]?.spec.args).toEqual(["acme-tool==1.2.0"]);
		expect(item?.options[3]?.spec.args).toEqual(["run", "-i", "--rm", "-e", "ACME_KEY", "acme/tool:1.2.0"]);
		for (const o of item?.options ?? []) expect(() => parseSpec(o.spec)).not.toThrow();
	});

	it("drops entries it cannot run and ignores junk", () => {
		const page = parseSearch({
			servers: [
				entry({ name: "a/templated", remotes: [{ type: "streamable-http", url: "https://{tenant}.x.test/mcp" }] }),
				entry({ name: "a/needs-arg", packages: [{ registryType: "npm", identifier: "p", packageArguments: [{ type: "positional", isRequired: true }] }] }),
				entry({ name: "a/dup", remotes: [{ type: "sse", url: "http://x.test/sse" }] }),
				entry({ name: "a/dup", remotes: [{ type: "sse", url: "http://x.test/sse" }] }),
				null,
				{ nope: 1 },
			],
		});
		expect(page.items.map((i) => i.name)).toEqual(["a/dup"]);
		expect(parseSearch("garbage").items).toEqual([]);
	});
});
