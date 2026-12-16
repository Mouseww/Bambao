// The launch policy (docs/runtime-parity-impl-plan.md 2.C) as opencode configuration. Pure functions only; the session
// puts the result into OPENCODE_CONFIG_CONTENT when it starts `opencode serve`, or into the session's permission rules on
// a shared server. Every key below was checked against the opencode 1.19.6 config schema
// (packages/core/src/v1/config/*.ts at tag v1.19.6) and the current https://opencode.ai/config.json:
// - `compaction.auto`, `compaction.reserved` (tokens kept free: usable = model.limit.input - reserved)
// - `agent.<name>.prompt` (replaces opencode's provider prompt; environment and AGENTS.md still follow)
// - `permission.<name>` = "ask" | "allow" | "deny" (a "*" deny hides the tool)
// - `provider.<id>.options.baseURL`, `skills.paths`, `mcp.<name>` local/remote
import type { LaunchPolicyKey } from "@bambao/protocol";
import type { PolicyApplyResult } from "../policy-coordinator.ts";
import { type LaunchPolicy, modeAllows, NO_VEIL, veilBaseUrl } from "../launch-policy.ts";
import type { UserMcpServer } from "../user-mcp.ts";
import { mcpPrefix } from "./opencode-mapper.ts";

export type PermissionAction = "ask" | "allow" | "deny";
export type PermissionRule = { permission: string; pattern: string; action: PermissionAction };

/** What a policy without the host (tests, old hosts) means: opencode's defaults plus the user's MCP servers. */
export function defaultPolicy(mcpServers: UserMcpServer[] = []): LaunchPolicy {
	return { autoCompaction: true, compactPercent: 100, mode: null, veil: NO_VEIL, skillDirs: [], mcpServers };
}

// ---------- MCP ----------

/** The user's servers in opencode's `mcp` form; names already taken (the tool bus) are skipped. */
export function mcpConfig(servers: readonly UserMcpServer[], taken: readonly string[] = []): Record<string, unknown> {
	const entries = servers
		.filter((s) => !taken.includes(s.name))
		.map((s): [string, unknown] =>
			s.type === "http"
				? [s.name, { type: "remote", url: s.url, headers: { ...s.headers }, enabled: true }]
				: [s.name, { type: "local", command: [s.command, ...s.args], environment: { ...s.env }, enabled: true, ...(s.cwd ? { cwd: s.cwd } : {}) }],
		);
	return Object.fromEntries(entries);
}

// ---------- tools (mode whitelist) ----------

/** opencode permission names and the canonical (PI) tool names each one stands for. */
const NATIVE_PERMISSIONS: Readonly<Record<string, readonly string[]>> = {
	bash: ["bash"],
	read: ["read"],
	edit: ["edit", "write"],
	glob: ["find"],
	grep: ["grep"],
	list: ["ls"],
	webfetch: ["web_fetch"],
	websearch: ["web_search"],
	todowrite: ["todo_write"],
	task: ["subagent"],
	lsp: ["lsp"],
	skill: ["read", "skill"],
};

/** Any canonical name standing in for an MCP tool; `mcp_call` in a whitelist opens all of them. */
const ANY_MCP_TOOL = "mcp__any";

export interface ToolSurface {
	/** Name of this chat's tool bus inside opencode. */
	busServer: string;
	/** Names of the Bambao tools on the bus. */
	busTools: readonly string[];
	/** Names of the user's own MCP servers given to opencode. */
	userServers: readonly string[];
}

/**
 * Permission names to deny so that only the mode's tools stay: opencode's own tools by mapping, Bambao tools by exact
 * id, the user's MCP servers as a whole. Explicit names rather than a leading `"*": "deny"`, because opencode merges the
 * user's own `permission` keys first and the last matching rule wins. Empty when the mode restricts nothing.
 */
export function deniedPermissions(tools: readonly string[], surface: ToolSurface): string[] {
	if (!tools.length) return [];
	const native = Object.entries(NATIVE_PERMISSIONS)
		.filter(([, canonical]) => !canonical.some((name) => modeAllows(tools, name)))
		.map(([permission]) => permission);
	const busPrefix = mcpPrefix(surface.busServer);
	const bus = [...new Set(surface.busTools)].filter((name) => !modeAllows(tools, name)).map((name) => `${busPrefix}${name.replace(/[^a-zA-Z0-9_-]/g, "_")}`);
	const servers = modeAllows(tools, ANY_MCP_TOOL) ? [] : surface.userServers.map((server) => `${mcpPrefix(server)}*`);
	return [...native, ...bus.sort(), ...servers];
}

/** `base` with every denied name set to "deny" (keys of `base` keep their place). */
export function permissionConfig(base: Readonly<Record<string, PermissionAction>>, denied: readonly string[]): Record<string, PermissionAction> {
	return { ...base, ...Object.fromEntries(denied.map((name) => [name, "deny" as const])) };
}

/** The same denials as session rules (server mode, PATCH /session/:id). */
export function denyRules(denied: readonly string[]): PermissionRule[] {
	return denied.map((permission) => ({ permission, pattern: "*", action: "deny" }));
}

// ---------- compaction ----------

/**
 * Tokens opencode keeps free before it compacts, from the percent threshold; undefined at 100 % (opencode's own
 * default) or when the window is unknown (the user's own providers).
 */
export function reservedTokens(compactPercent: number, window: number | null): number | undefined {
	if (!window || window <= 0 || compactPercent >= 100) return undefined;
	return Math.max(0, Math.round((window * (100 - compactPercent)) / 100));
}

export function compactionConfig(policy: LaunchPolicy, window: number | null): { auto: boolean; reserved?: number } {
	const reserved = policy.autoCompaction ? reservedTokens(policy.compactPercent, window) : undefined;
	return { auto: policy.autoCompaction, ...(reserved !== undefined ? { reserved } : {}) };
}

// ---------- mode prompt ----------

/** opencode's base prompt is replaced only by an agent prompt, which a process of our own can set. */
export function agentConfig(policy: LaunchPolicy): Record<string, unknown> | undefined {
	const mode = policy.mode;
	if (!mode || mode.compose === "append" || !mode.prompt.trim()) return undefined;
	return { build: { prompt: mode.prompt } };
}

/**
 * The per-request `system` text: Bambao's static context plus the mode. With `agentPrompt` the mode prompt already
 * replaced opencode's base prompt (replace keeps the context, strict drops it); without it (a shared server) the mode
 * prompt is added here for every compose.
 */
export function systemText(policy: LaunchPolicy, staticContext: string, agentPrompt: boolean): string {
	const mode = policy.mode?.prompt.trim() ? policy.mode : null;
	if (!mode) return staticContext;
	if (agentPrompt && mode.compose === "strict") return "";
	if (agentPrompt && mode.compose === "replace") return staticContext;
	if (mode.compose === "strict") return mode.prompt;
	return [staticContext, mode.prompt].filter(Boolean).join("\n\n");
}

// ---------- veil ----------

/**
 * Native providers pointed at the local veil relay. The AI SDK's Anthropic base URL carries `/v1`; OpenAI's upstream
 * already ends in it. ChatGPT login (opencode's Codex plugin) rewrites the URL itself and is not covered.
 */
export function veilProviders(policy: LaunchPolicy): Record<string, unknown> | undefined {
	const anthropic = veilBaseUrl(policy, "anthropic");
	const openai = veilBaseUrl(policy, "openai");
	if (!anthropic || !openai) return undefined;
	return { anthropic: { options: { baseURL: `${anthropic}/v1` } }, openai: { options: { baseURL: openai } } };
}

// ---------- assembly ----------

export interface PolicyConfigInput {
	policy: LaunchPolicy;
	/** Context window of the gateway model; null on the user's own providers. */
	gatewayWindow: number | null;
	surface: ToolSurface;
	/** opencode's permission rules before the mode applies. */
	basePermission: Readonly<Record<string, PermissionAction>>;
}

/** The policy part of OPENCODE_CONFIG_CONTENT (merged over the session's own keys by the caller). */
export function policyConfig(input: PolicyConfigInput): Record<string, unknown> {
	const { policy, gatewayWindow, surface } = input;
	const agent = agentConfig(policy);
	const veil = gatewayWindow === null ? veilProviders(policy) : undefined;
	return {
		compaction: compactionConfig(policy, gatewayWindow),
		permission: permissionConfig(input.basePermission, deniedPermissions(policy.mode?.tools ?? [], surface)),
		mcp: mcpConfig(policy.mcpServers, [surface.busServer]),
		...(agent ? { agent } : {}),
		...(policy.skillDirs.length ? { skills: { paths: [...policy.skillDirs] } } : {}),
		...(veil ? { provider: veil } : {}),
	};
}

// ---------- live changes ----------

export interface PolicyRoute {
	/** Attached to a shared server: its configuration is not ours to change. */
	attached: boolean;
	/** Model traffic goes through a Bambao gateway (window known, veil applied by the relay). */
	gateway: boolean;
}

function keyOutcome(key: LaunchPolicyKey, route: PolicyRoute): keyof PolicyApplyResult {
	if (route.attached) return key === "mode" ? "nextTurn" : "unsupported";
	if (key === "compactPercent") return route.gateway ? "nextTurn" : "unsupported";
	if (key === "veil") return route.gateway ? "live" : "nextTurn";
	return "nextTurn";
}

/**
 * Where each changed key lands. A process of our own takes everything at the next turn (restart); a shared server
 * only takes the mode (session rules and the per-request prompt); the threshold needs a known window; on a gateway the
 * veil is already the relay's.
 */
export function classifyPolicy(changed: readonly LaunchPolicyKey[], route: PolicyRoute): PolicyApplyResult {
	const result: PolicyApplyResult = { live: [], nextTurn: [], unsupported: [] };
	return changed.reduce<PolicyApplyResult>((acc, key) => {
		const bucket = keyOutcome(key, route);
		return { ...acc, [bucket]: [...acc[bucket], key] };
	}, result);
}
