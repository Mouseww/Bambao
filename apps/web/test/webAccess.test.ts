import { describe, expect, it } from "vitest";
import { connectorUrl } from "../src/lib/webAccess.ts";

describe("connectorUrl", () => {
	const view = { tunnelUrl: "https://calm-river.trycloudflare.com", path: "/web-mcp", token: "tok123" };

	it("puts the token in the path and ends with /mcp", () => {
		expect(connectorUrl(view)).toBe("https://calm-river.trycloudflare.com/web-mcp/tok123/mcp");
	});

	it("hides the token when masked", () => {
		const masked = connectorUrl(view, true);
		expect(masked).not.toContain("tok123");
		expect(masked.startsWith("https://calm-river.trycloudflare.com/web-mcp/")).toBe(true);
	});

	it("does not double the slash when the tunnel address ends with one", () => {
		expect(connectorUrl({ ...view, tunnelUrl: "https://x.example/" })).toBe("https://x.example/web-mcp/tok123/mcp");
	});
});
