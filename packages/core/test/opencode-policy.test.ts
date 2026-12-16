// The launch policy as opencode configuration (docs/runtime-parity-impl-plan.md 2.C): pure builders, plus the session's
// OPENCODE_CONFIG_CONTENT and its policy handling with the process stubbed out (no opencode CLI needed).
import type { GatewayConfig } from "@bambao/protocol";
import { describe, expect, it, vi } from "vitest";
import type { LaunchPolicy } from "../src/agent/launch-policy.ts";
import { NO_VEIL } from "../src/agent/launch-policy.ts";
import {
	agentConfig,
	classifyPolicy,
	compactionConfig,
	defaultPolicy,
	deniedPermissions,
	mcpConfig,
	permissionConfig,
	policyConfig,
	reservedTokens,
	systemText,
	veilProviders,
} from "../src/agent/opencode/opencode-policy.ts";
import { OpenCodeSession, sessionPermissions } from "../src/agent/opencode/opencode-session.ts";
import type { UserMcpServer } from "../src/agent/user-mcp.ts";

const stdio: UserMcpServer = { name: "files", type: "stdio", command: "npx", args: ["-y", "@x/files"], env: { TOKEN: "t" }, cwd: "/work" };
const http: UserMcpServer = { name: "web", type: "http", url: "https://mcp.example/x", headers: { Authorization: "Bearer h" } };
const VEIL_ON = { enabled: true, relayBaseUrl: "http://127.0.0.1:7001/" };
const BASE = { edit: "ask", bash: "ask", webfetch: "ask", external_directory: "ask", doom_loop: "ask" } as const;
const surface = { busServer: "bambao", busTools: ["web_search", "remember", "exit_plan_mode"], userServers: ["files", "web"] };

const policy = (over: Partial<LaunchPolicy> = {}): LaunchPolicy => ({ ...defaultPolicy(), ...over });
const mode = (compose: "append" | "replace" | "strict", tools: string[] = [], prompt = "MODE BODY") => ({ id: "m", title: "M", compose, prompt, tools });

describe("mcpConfig", () => {
	it("maps stdio servers to local and http servers to remote", () => {
		expect(mcpConfig([stdio, http])).toEqual({
			files: { type: "local", command: ["npx", "-y", "@x/files"], environment: { TOKEN: "t" }, enabled: true, cwd: "/work" },
			web: { type: "remote", url: "https://mcp.example/x", headers: { Authorization: "Bearer h" }, enabled: true },
		});
	});

	it("leaves out a cwd that is not set and names already taken", () => {
		const { cwd: _cwd, ...noCwd } = stdio;
		expect(mcpConfig([noCwd as UserMcpServer, { ...http, name: "bambao" }], ["bambao"])).toEqual({
			files: { type: "local", command: ["npx", "-y", "@x/files"], environment: { TOKEN: "t" }, enabled: true },
		});
	});
});

describe("deniedPermissions", () => {
	it("restricts nothing without a whitelist", () => {
		expect(deniedPermissions([], surface)).toEqual([]);
	});

	it("denies opencode tools, Bambao tools and user servers outside the whitelist", () => {
		const denied = deniedPermissions(["read", "grep", "remember"], surface);
		expect(denied).toEqual(expect.arrayContaining(["bash", "edit", "glob", "list", "webfetch", "websearch", "todowrite", "task", "lsp", "bambao_web_search", "files_*", "web_*"]));
		expect(denied).not.toContain("read");
		expect(denied).not.toContain("grep");
		expect(denied).not.toContain("skill");
		expect(denied).not.toContain("bambao_remember");
		expect(denied).not.toContain("bambao_exit_plan_mode");
	});

	it("keeps edit when either edit or write is allowed, and user servers with mcp_call", () => {
		const denied = deniedPermissions(["write", "mcp_call"], surface);
		expect(denied).not.toContain("edit");
		expect(denied.some((d) => d.endsWith("_*"))).toBe(false);
	});

	it("uses the bus prefix of a shared server", () => {
		expect(deniedPermissions(["read"], { ...surface, busServer: "bambao-abc" })).toContain("bambao-abc_web_search");
	});
});

describe("permissionConfig and session rules", () => {
	it("adds denials without moving the base keys", () => {
		const out = permissionConfig(BASE, ["bash", "glob"]);
		expect(out).toEqual({ ...BASE, bash: "deny", glob: "deny" });
		expect(Object.keys(out).slice(0, 5)).toEqual(Object.keys(BASE));
	});

	it("puts the mode's denials after the server rules", () => {
		const rules = sessionPermissions(["bambao-other_echo"], ["bash"]);
		expect(rules.at(-1)).toEqual({ permission: "bash", pattern: "*", action: "deny" });
		expect(rules.find((r) => r.permission === "bambao-other_echo")?.action).toBe("deny");
	});
});

describe("compaction", () => {
	it("turns the percent into reserved tokens when the window is known", () => {
		expect(reservedTokens(80, 200_000)).toBe(40_000);
		expect(reservedTokens(100, 200_000)).toBeUndefined();
		expect(reservedTokens(80, null)).toBeUndefined();
	});

	it("writes auto, and reserved only while auto compaction is on", () => {
		expect(compactionConfig(policy({ compactPercent: 90 }), 100_000)).toEqual({ auto: true, reserved: 10_000 });
		expect(compactionConfig(policy({ autoCompaction: false, compactPercent: 90 }), 100_000)).toEqual({ auto: false });
		expect(compactionConfig(policy({ compactPercent: 90 }), null)).toEqual({ auto: true });
	});
});

describe("mode prompt", () => {
	it("sets the build agent prompt for replace and strict only", () => {
		expect(agentConfig(policy())).toBeUndefined();
		expect(agentConfig(policy({ mode: mode("append") }))).toBeUndefined();
		expect(agentConfig(policy({ mode: mode("replace") }))).toEqual({ build: { prompt: "MODE BODY" } });
		expect(agentConfig(policy({ mode: mode("strict", [], "  ") }))).toBeUndefined();
	});

	it("composes the per-request system text", () => {
		expect(systemText(policy(), "CTX", true)).toBe("CTX");
		expect(systemText(policy({ mode: mode("append") }), "CTX", true)).toBe("CTX\n\nMODE BODY");
		expect(systemText(policy({ mode: mode("replace") }), "CTX", true)).toBe("CTX");
		expect(systemText(policy({ mode: mode("strict") }), "CTX", true)).toBe("");
		// A shared server cannot take an agent prompt: the mode goes into the request.
		expect(systemText(policy({ mode: mode("replace") }), "CTX", false)).toBe("CTX\n\nMODE BODY");
		expect(systemText(policy({ mode: mode("strict") }), "CTX", false)).toBe("MODE BODY");
		expect(systemText(policy({ mode: mode("append") }), "", false)).toBe("MODE BODY");
	});
});

describe("veil", () => {
	it("points the native providers at the relay", () => {
		expect(veilProviders(policy())).toBeUndefined();
		expect(veilProviders(policy({ veil: { enabled: true, relayBaseUrl: null } }))).toBeUndefined();
		expect(veilProviders(policy({ veil: VEIL_ON }))).toEqual({
			anthropic: { options: { baseURL: "http://127.0.0.1:7001/__veil/anthropic/v1" } },
			openai: { options: { baseURL: "http://127.0.0.1:7001/__veil/openai" } },
		});
	});
});

describe("policyConfig", () => {
	it("writes opencode defaults for an empty policy", () => {
		expect(policyConfig({ policy: policy(), gatewayWindow: null, surface, basePermission: BASE })).toEqual({ compaction: { auto: true }, permission: { ...BASE }, mcp: {} });
	});

	it("writes every key of a full policy", () => {
		const full = policy({ autoCompaction: true, compactPercent: 75, mode: mode("replace", ["read"]), veil: VEIL_ON, skillDirs: ["/s/a", "/s/b"], mcpServers: [stdio] });
		const out = policyConfig({ policy: full, gatewayWindow: null, surface, basePermission: BASE });
		expect(out.compaction).toEqual({ auto: true });
		expect(out.agent).toEqual({ build: { prompt: "MODE BODY" } });
		expect(out.skills).toEqual({ paths: ["/s/a", "/s/b"] });
		expect(out.mcp).toEqual(mcpConfig([stdio]));
		expect((out.permission as Record<string, string>).bash).toBe("deny");
		expect(out.provider).toEqual(veilProviders(full));
	});

	it("leaves the veil to the gateway relay and sizes the threshold by the gateway window", () => {
		const out = policyConfig({ policy: policy({ compactPercent: 75, veil: VEIL_ON }), gatewayWindow: 100_000, surface, basePermission: BASE });
		expect(out.provider).toBeUndefined();
		expect(out.compaction).toEqual({ auto: true, reserved: 25_000 });
	});
});

describe("classifyPolicy", () => {
	const all = ["autoCompaction", "compactPercent", "mode", "veil", "skills", "mcp"] as const;

	it("restarts its own process for everything on native providers but the threshold", () => {
		expect(classifyPolicy(all, { attached: false, gateway: false })).toEqual({ live: [], nextTurn: ["autoCompaction", "mode", "veil", "skills", "mcp"], unsupported: ["compactPercent"] });
	});

	it("on a gateway takes the threshold and leaves the veil to the relay", () => {
		expect(classifyPolicy(all, { attached: false, gateway: true })).toEqual({ live: ["veil"], nextTurn: ["autoCompaction", "compactPercent", "mode", "skills", "mcp"], unsupported: [] });
	});

	it("on a shared server takes only the mode", () => {
		expect(classifyPolicy(all, { attached: true, gateway: false })).toEqual({ live: [], nextTurn: ["mode"], unsupported: ["autoCompaction", "compactPercent", "veil", "skills", "mcp"] });
	});
});

// ---------- the session, process stubbed ----------

const gateway: GatewayConfig = { id: "gw", name: "gw", format: "openai-completions", baseUrl: "http://gw/v1", auth: { type: "bearer" }, apiKey: "k", models: [{ id: "m1", name: "M1", contextWindow: 100_000 }] } as GatewayConfig;

function session(opts: { policy?: LaunchPolicy; endpoint?: boolean; gateway?: boolean } = {}) {
	const services = { gateway: () => gateway, plugins: { externalView: async () => ({ tools: [], mcpServers: [] }) } } as never;
	const init = { permission: { planExitTool: () => ({ name: "exit_plan_mode" }) }, ui: {}, gateway: opts.gateway ? { mode: "bambao", gatewayId: "gw", model: { provider: "gw", id: "m1" } } : undefined, ...(opts.policy ? { policy: async () => opts.policy! } : {}) } as never;
	const s = new OpenCodeSession({ id: "chat-1", cwd: "/work", init, services, model: { provider: opts.gateway ? "gw" : "opencode", id: opts.gateway ? "m1" : "default" }, ...(opts.endpoint ? { endpoint: async () => ({ url: "http://127.0.0.1:4096" }) } : {}) } as never);
	const raw = s as unknown as Record<string, unknown>;
	raw.busSession = { url: "http://127.0.0.1:9/mcp", token: "t" };
	raw.grant = { baseUrl: "http://127.0.0.1:8", token: "g" };
	if (opts.policy) raw.policy = opts.policy;
	return { s, raw, build: () => (raw.buildConfig as () => Record<string, any>).call(s) };
}

describe("OpenCodeSession config", () => {
	it("hands the user's MCP servers to opencode next to the tool bus (bug fix)", () => {
		const { build } = session({ policy: policy({ mcpServers: [stdio, http] }) });
		const mcp = build().mcp;
		expect(Object.keys(mcp).sort()).toEqual(["bambao", "files", "web"]);
		expect(mcp.files.type).toBe("local");
		expect(mcp.bambao.headers.Authorization).toBe("Bearer {env:BAMBAO_MCP_TOKEN}");
	});

	it("keeps the gate rules, routes the veil and writes compaction on native providers", () => {
		const config = session({ policy: policy({ autoCompaction: false, veil: VEIL_ON }) }).build();
		expect(config.permission).toEqual(BASE);
		expect(config.compaction).toEqual({ auto: false });
		expect(config.provider.anthropic.options.baseURL).toContain("/__veil/anthropic/v1");
		expect(config.enabled_providers).toBeUndefined();
	});

	it("on a gateway sets the input limit so opencode honours the reserved tokens", () => {
		const config = session({ gateway: true, policy: policy({ compactPercent: 80, veil: VEIL_ON }) }).build();
		expect(config.compaction).toEqual({ auto: true, reserved: 20_000 });
		expect(config.provider.bambao.models.m1.limit).toEqual({ context: 100_000, input: 100_000, output: 16_384 });
		expect(config.provider.anthropic).toBeUndefined();
	});

	it("switches off the servers of the user's own opencode config outside the whitelist", () => {
		const { raw, build } = session({ policy: policy({ mode: mode("strict", ["read"]), mcpServers: [stdio] }) });
		raw.nativeMcpServers = ["github", "files", "bambao"];
		const permission = build().permission;
		expect(permission["github_*"]).toBe("deny");
		expect(permission["files_*"]).toBe("deny");
		// the chat's own tool bus is never denied as a whole
		expect(permission["bambao_*"]).toBeUndefined();
		const open = session({ policy: policy({ mode: mode("strict", ["read", "mcp_call"]) }) });
		open.raw.nativeMcpServers = ["github"];
		expect(open.build().permission["github_*"]).toBeUndefined();
	});

	it("on a shared server denies the server's own MCP servers, not the Bambao buses", async () => {
		const { s, raw } = session({ endpoint: true, policy: policy({ mode: mode("strict", ["read"]) }) });
		raw.sessionId = "ses_1";
		let patched: { permission: { permission: string; pattern: string; action: string }[] } | undefined;
		const server = {
			request: async (method: string, path: string, body?: unknown) => {
				if (method === "GET" && path === "/mcp") return { github: {}, "bambao-otherchat": {} };
				if (method === "PATCH") patched = body as typeof patched;
				return {};
			},
		};
		await (raw.lockTools as (srv: unknown) => Promise<void>).call(s, server);
		const denied = patched!.permission.filter((r) => r.action === "deny").map((r) => r.permission);
		expect(denied).toContain("github_*");
		expect(denied.some((p) => p.startsWith("bambao-otherchat_") && p.endsWith("*"))).toBe(false);
	});

	it("leaves the gateway limits alone at 100 percent", () => {
		const config = session({ gateway: true, policy: policy({ compactPercent: 100 }) }).build();
		expect(config.provider.bambao.models.m1.limit).toEqual({ context: 100_000, output: 16_384 });
		expect(config.compaction).toEqual({ auto: true });
	});
});

describe("OpenCodeSession.applyPolicy", () => {
	it("keeps a next-turn policy pending and restarts once at the next prompt boundary", async () => {
		const { s, raw } = session({ policy: policy() });
		const next = policy({ mode: mode("replace") });
		expect(s.applyPolicy(next, ["mode"])).toEqual({ live: [], nextTurn: ["mode"], unsupported: [] });
		expect(raw.pendingPolicy).toBe(next);
		const replace = vi.fn(async () => {});
		raw.server = { running: true };
		raw.replaceProcess = replace;
		await (raw.applyPendingPolicy as () => Promise<void>).call(s);
		await (raw.applyPendingPolicy as () => Promise<void>).call(s);
		expect(replace).toHaveBeenCalledTimes(1);
		expect(raw.pendingPolicy).toBeUndefined();
	});

	it("shares one restart between concurrent callers and keeps a change applied meanwhile pending", async () => {
		const { s, raw } = session({ policy: policy() });
		s.applyPolicy(policy({ mode: mode("replace") }), ["mode"]);
		let finish: () => void = () => {};
		const replace = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
		raw.server = { running: true };
		raw.replaceProcess = replace;
		const apply = () => (raw.applyPendingPolicy as () => Promise<void>).call(s);
		const both = Promise.all([apply(), apply()]);
		// A change while the restart runs is not lost.
		const later = policy({ mode: mode("append") });
		s.applyPolicy(later, ["mode"]);
		finish();
		await both;
		expect(replace).toHaveBeenCalledTimes(1);
		expect(raw.pendingPolicy).toBe(later);
		const again = apply();
		finish();
		await again;
		expect(replace).toHaveBeenCalledTimes(2);
	});

	it("does not restart for keys it cannot apply", () => {
		const { s, raw } = session({ policy: policy() });
		expect(s.applyPolicy(policy({ compactPercent: 50 }), ["compactPercent"])).toEqual({ live: [], nextTurn: [], unsupported: ["compactPercent"] });
		expect(raw.pendingPolicy).toBeUndefined();
	});

	it("on a shared server takes the mode at once and never restarts", async () => {
		const { s, raw } = session({ endpoint: true, policy: policy() });
		const next = policy({ mode: mode("strict", ["read"]), autoCompaction: false });
		expect(s.applyPolicy(next, ["mode", "autoCompaction"])).toEqual({ live: [], nextTurn: ["mode"], unsupported: ["autoCompaction"] });
		expect((raw.policy as LaunchPolicy).mode).toEqual(next.mode);
		expect((raw.policy as LaunchPolicy).autoCompaction).toBe(true);
		expect(raw.pendingPolicy).toBeUndefined();
	});

	it("reads the host's policy on every start, else the defaults", async () => {
		const host = policy({ skillDirs: ["/s/a"] });
		const { raw, s } = session({ policy: host });
		expect(await (raw.readPolicy as () => Promise<LaunchPolicy>).call(s)).toBe(host);
		const bare = session();
		expect(await (bare.raw.readPolicy as () => Promise<LaunchPolicy>).call(bare.s)).toEqual({ ...defaultPolicy(), veil: NO_VEIL });
	});
});
