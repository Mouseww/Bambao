// What every runtime applies when it starts its process: compaction, the active mode, the privacy veil, skills and MCP
// servers (docs/runtime-parity-impl-plan.md 1.4). Pure functions; the PolicyCoordinator keeps it current per chat.
import { basename } from "node:path";
import type { LaunchPolicyKey } from "@bambao/protocol";
import type { ModePolicy, PolicyContribution, VeilPolicy } from "@bambao/plugin-sdk";
import type { UserMcpServer } from "./user-mcp.ts";

export interface LaunchPolicy {
	autoCompaction: boolean;
	/** 1..100, percent of the context window. */
	compactPercent: number;
	mode: ModePolicy | null;
	veil: VeilPolicy;
	skillDirs: string[];
	mcpServers: UserMcpServer[];
}

export const NO_VEIL: VeilPolicy = { enabled: false, relayBaseUrl: null };

const MODE_COMPOSE: readonly ModePolicy["compose"][] = ["append", "replace", "strict"];
/** Tool names that pass every mode whitelist. */
const ALWAYS_ALLOWED_TOOLS: readonly string[] = ["exit_plan_mode"];
const MCP_CALL_TOOL = "mcp_call";
const MCP_TOOL_PREFIX = "mcp__";

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : []);

function clampPercent(value: number): number {
	if (!Number.isFinite(value)) return 100;
	return Math.min(100, Math.max(1, Math.round(value)));
}

/** A mode from plugin code, kept only when its shape is valid; anything else means "no mode". */
export function sanitizeMode(value: unknown): ModePolicy | null {
	if (!isRecord(value)) return null;
	const { id, title, compose, prompt } = value;
	if (typeof id !== "string" || typeof prompt !== "string") return null;
	if (!MODE_COMPOSE.includes(compose as ModePolicy["compose"])) return null;
	return { id, title: typeof title === "string" ? title : id, compose: compose as ModePolicy["compose"], prompt, tools: strings(value.tools) };
}

/** A veil from plugin code; an invalid shape is `undefined` (the contribution is ignored). */
export function sanitizeVeil(value: unknown): VeilPolicy | undefined {
	if (!isRecord(value) || typeof value.enabled !== "boolean") return undefined;
	return { enabled: value.enabled, relayBaseUrl: loopbackHttpUrl(value.relayBaseUrl) };
}

const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** The relay base URL only when it is plain http on a loopback host: model traffic and its credentials go there. */
function loopbackHttpUrl(value: unknown): string | null {
	if (typeof value !== "string" || !value) return null;
	try {
		const url = new URL(value);
		return url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname.toLowerCase()) && !url.username && !url.password ? value : null;
	} catch {
		return null;
	}
}

/** Keeps the first folder of each folder name. */
function uniqueByFolderName(dirs: readonly string[]): string[] {
	const seen = new Set<string>();
	return dirs.filter((dir) => {
		const key = basename(dir.replace(/[\\/]+$/, ""));
		if (!key || seen.has(key)) return false;
		seen.add(key);
		return true;
	});
}

/**
 * Folds plugin answers in plugin order: a later `mode` (null included) or `veil` wins, `skillDirs` are concatenated and
 * de-duplicated by folder name. Plugin code may return anything; malformed parts are dropped.
 */
export function mergeContributions(parts: readonly unknown[]): PolicyContribution {
	return parts.reduce<PolicyContribution>((acc, part) => {
		if (!isRecord(part)) return acc;
		const next: PolicyContribution = { ...acc };
		if ("mode" in part && part.mode !== undefined) next.mode = sanitizeMode(part.mode);
		const veil = sanitizeVeil(part.veil);
		if (veil) next.veil = veil;
		const dirs = strings(part.skillDirs).filter((d) => d.trim());
		if (dirs.length) next.skillDirs = uniqueByFolderName([...(acc.skillDirs ?? []), ...dirs]);
		return next;
	}, {});
}

export function computeLaunchPolicy(input: { autoCompaction: boolean; compactPercent: number; contribution: PolicyContribution; mcpServers: UserMcpServer[] }): LaunchPolicy {
	const { contribution } = input;
	return {
		autoCompaction: input.autoCompaction,
		compactPercent: clampPercent(input.compactPercent),
		mode: contribution.mode ?? null,
		veil: contribution.veil ?? NO_VEIL,
		skillDirs: uniqueByFolderName(contribution.skillDirs ?? []),
		mcpServers: [...input.mcpServers],
	};
}

/** JSON with object keys sorted, so two equal values always print the same. */
function stableJson(value: unknown): string {
	if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
	if (isRecord(value)) {
		const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
		return `{${keys.map((k) => `${JSON.stringify(k)}:${stableJson(value[k])}`).join(",")}}`;
	}
	return JSON.stringify(value ?? null);
}

/** Order-insensitive form of a list. */
const unordered = (items: readonly unknown[]): string => stableJson(items.map(stableJson).sort());

const POLICY_FIELDS: readonly { key: LaunchPolicyKey; value: (p: LaunchPolicy) => string }[] = [
	{ key: "autoCompaction", value: (p) => stableJson(p.autoCompaction) },
	{ key: "compactPercent", value: (p) => stableJson(p.compactPercent) },
	{ key: "mode", value: (p) => stableJson(p.mode) },
	{ key: "veil", value: (p) => stableJson(p.veil) },
	{ key: "skills", value: (p) => unordered(p.skillDirs) },
	{ key: "mcp", value: (p) => unordered(p.mcpServers) },
];

/** Keys whose value differs (stable JSON compare; skillDirs and mcpServers order-insensitive). */
export function diffPolicy(a: LaunchPolicy, b: LaunchPolicy): LaunchPolicyKey[] {
	return POLICY_FIELDS.filter((field) => field.value(a) !== field.value(b)).map((field) => field.key);
}

export const VEIL_UPSTREAMS = {
	anthropic: "https://api.anthropic.com",
	"chatgpt-codex": "https://chatgpt.com/backend-api/codex",
	openai: "https://api.openai.com/v1",
} as const;
export type VeilUpstream = keyof typeof VEIL_UPSTREAMS;

/** `${relayBaseUrl}/__veil/${key}` when veil enabled and relay running, else null. */
export function veilBaseUrl(policy: LaunchPolicy, key: VeilUpstream): string | null {
	const { enabled, relayBaseUrl } = policy.veil;
	if (!enabled || !relayBaseUrl) return null;
	return `${relayBaseUrl.replace(/\/+$/, "")}/__veil/${key}`;
}

/** `mcp_call` opens every `mcp__*` tool; exit_plan_mode is always allowed. */
export function modeAllows(tools: readonly string[], canonicalName: string): boolean {
	if (!tools.length) return true;
	if (ALWAYS_ALLOWED_TOOLS.includes(canonicalName)) return true;
	if (tools.includes(canonicalName)) return true;
	return canonicalName.startsWith(MCP_TOOL_PREFIX) && tools.includes(MCP_CALL_TOOL);
}
