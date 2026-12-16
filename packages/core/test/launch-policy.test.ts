import { describe, expect, it } from "vitest";
import type { ModePolicy } from "@bambao/plugin-sdk";
import { paritySupport, RUNTIME_PARITY, supportedRuntimes } from "@bambao/protocol";
import { computeLaunchPolicy, diffPolicy, type LaunchPolicy, mergeContributions, modeAllows, NO_VEIL, sanitizeVeil, veilBaseUrl } from "../src/agent/launch-policy.ts";
import type { UserMcpServer } from "../src/agent/user-mcp.ts";

const mode = (over: Partial<ModePolicy> = {}): ModePolicy => ({ id: "m1", title: "Research", compose: "append", prompt: "Be careful.", tools: [], ...over });
const stdio = (name: string): UserMcpServer => ({ name, type: "stdio", command: "npx", args: [name], env: {} });

const base = (over: Partial<LaunchPolicy> = {}): LaunchPolicy => ({
	...computeLaunchPolicy({ autoCompaction: true, compactPercent: 80, contribution: {}, mcpServers: [] }),
	...over,
});

describe("computeLaunchPolicy", () => {
	it("fills defaults: no mode, no veil, no skills", () => {
		const p = computeLaunchPolicy({ autoCompaction: false, compactPercent: 75, contribution: {}, mcpServers: [] });
		expect(p).toEqual({ autoCompaction: false, compactPercent: 75, mode: null, veil: NO_VEIL, skillDirs: [], mcpServers: [] });
	});

	it("clamps the percent into 1..100", () => {
		expect(computeLaunchPolicy({ autoCompaction: true, compactPercent: 0, contribution: {}, mcpServers: [] }).compactPercent).toBe(1);
		expect(computeLaunchPolicy({ autoCompaction: true, compactPercent: 250, contribution: {}, mcpServers: [] }).compactPercent).toBe(100);
	});

	it("takes mode, veil and skills from the contribution", () => {
		const veil = { enabled: true, relayBaseUrl: "http://127.0.0.1:9" };
		const p = computeLaunchPolicy({ autoCompaction: true, compactPercent: 80, contribution: { mode: mode(), veil, skillDirs: ["/a/x", "/b/x", "/c/y"] }, mcpServers: [stdio("s")] });
		expect(p.mode?.id).toBe("m1");
		expect(p.veil).toEqual(veil);
		expect(p.skillDirs).toEqual(["/a/x", "/c/y"]);
		expect(p.mcpServers.map((s) => s.name)).toEqual(["s"]);
	});
});

describe("mergeContributions", () => {
	it("later mode and veil win, skill folders concatenate and de-duplicate by folder name", () => {
		const merged = mergeContributions([
			{ mode: mode({ id: "first" }), veil: { enabled: true, relayBaseUrl: null }, skillDirs: ["/one/pdf"] },
			{ mode: mode({ id: "second" }), skillDirs: ["/two/pdf", "/two/xlsx"] },
			{ veil: { enabled: false, relayBaseUrl: "http://127.0.0.1:1" } },
		]);
		expect(merged.mode?.id).toBe("second");
		expect(merged.veil).toEqual({ enabled: false, relayBaseUrl: "http://127.0.0.1:1" });
		expect(merged.skillDirs).toEqual(["/one/pdf", "/two/xlsx"]);
	});

	it("a later null mode clears an earlier one; malformed parts are dropped", () => {
		const merged = mergeContributions([{ mode: mode() }, undefined, "junk", { mode: null }, { mode: { id: 1 } }, { veil: { enabled: "yes" } }, { skillDirs: [3, ""] }]);
		expect(merged.mode).toBeNull();
		expect(merged.veil).toBeUndefined();
		expect(merged.skillDirs).toBeUndefined();
	});
});

describe("diffPolicy", () => {
	it("is empty for equal policies", () => {
		expect(diffPolicy(base(), base())).toEqual([]);
	});

	it("names each changed key", () => {
		const a = base();
		const b = base({ autoCompaction: false, compactPercent: 60, mode: mode(), veil: { enabled: true, relayBaseUrl: null }, skillDirs: ["/s"], mcpServers: [stdio("x")] });
		expect(diffPolicy(a, b)).toEqual(["autoCompaction", "compactPercent", "mode", "veil", "skills", "mcp"]);
	});

	it("ignores the order of skills and MCP servers, and the key order of objects", () => {
		const a = base({ skillDirs: ["/a", "/b"], mcpServers: [stdio("x"), stdio("y")], mode: mode() });
		const reordered = { tools: [], prompt: "Be careful.", compose: "append", title: "Research", id: "m1" } as ModePolicy;
		const b = base({ skillDirs: ["/b", "/a"], mcpServers: [stdio("y"), stdio("x")], mode: reordered });
		expect(diffPolicy(a, b)).toEqual([]);
	});
});

describe("veilBaseUrl", () => {
	it("is null unless the veil is on and the relay runs", () => {
		expect(veilBaseUrl(base(), "anthropic")).toBeNull();
		expect(veilBaseUrl(base({ veil: { enabled: true, relayBaseUrl: null } }), "anthropic")).toBeNull();
		expect(veilBaseUrl(base({ veil: { enabled: false, relayBaseUrl: "http://127.0.0.1:5" } }), "openai")).toBeNull();
	});

	it("points at the relay's prefix for the upstream", () => {
		const p = base({ veil: { enabled: true, relayBaseUrl: "http://127.0.0.1:5/" } });
		expect(veilBaseUrl(p, "chatgpt-codex")).toBe("http://127.0.0.1:5/__veil/chatgpt-codex");
	});
});

describe("modeAllows", () => {
	it("an empty list allows everything", () => {
		expect(modeAllows([], "bash")).toBe(true);
	});

	it("allows listed tools and exit_plan_mode only", () => {
		expect(modeAllows(["read"], "read")).toBe(true);
		expect(modeAllows(["read"], "bash")).toBe(false);
		expect(modeAllows(["read"], "exit_plan_mode")).toBe(true);
	});

	it("mcp_call opens every mcp__ tool", () => {
		expect(modeAllows(["read"], "mcp__github__search")).toBe(false);
		expect(modeAllows(["mcp_call"], "mcp__github__search")).toBe(true);
	});
});

describe("runtime parity labels", () => {
	it("lists supporting runtimes in display order", () => {
		expect(supportedRuntimes("rewind")).toEqual(["pi", "claude-code"]);
		expect(supportedRuntimes("contextMode")).toEqual(["pi"]);
		expect(supportedRuntimes("mcp")).toEqual(["pi", "claude-code", "codex", "opencode", "acp"]);
	});

	it("answers per target, remote included", () => {
		expect(paritySupport("codex", "modeTools")).toBe("partial");
		expect(paritySupport("remote", "mcp")).toBe("none");
		expect(Object.keys(RUNTIME_PARITY)).toContain("subscriptionLogin");
	});
});

describe("sanitizeVeil", () => {
	it("keeps the relay base URL only when it is http on a loopback host", () => {
		const relay = (relayBaseUrl: unknown) => sanitizeVeil({ enabled: true, relayBaseUrl })?.relayBaseUrl;
		expect(relay("http://127.0.0.1:18787")).toBe("http://127.0.0.1:18787");
		expect(relay("http://localhost:1")).toBe("http://localhost:1");
		expect(relay("http://[::1]:1")).toBe("http://[::1]:1");
		for (const bad of ["https://127.0.0.1:1", "http://evil.example:80", "http://127.0.0.1.evil.example", "http://u:p@127.0.0.1:1", "ftp://127.0.0.1", "not a url", "", 5]) expect(relay(bad)).toBeNull();
	});
});
