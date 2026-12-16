// How a launch policy (compaction, mode, veil, skills) becomes Claude Code launch options
// (docs/runtime-parity-impl-plan.md 2.A). Pure builders; ClaudeCodeSession wires them into `query()`.
import type { LaunchPolicyKey } from "@bambao/protocol";
import type { ModePolicy } from "@bambao/plugin-sdk";
import type { Options } from "@anthropic-ai/claude-agent-sdk";
import { modeAllows, veilBaseUrl, type LaunchPolicy } from "../launch-policy.ts";
import type { PolicyApplyResult } from "../policy-coordinator.ts";
import { canonicalTool } from "./tool-map.ts";

/** Claude Code's threshold override, a percent of the context window (it can only lower the built-in threshold). */
export const CC_AUTOCOMPACT_PCT_ENV = "CLAUDE_AUTOCOMPACT_PCT_OVERRIDE";
/** Claude Code's native tool that leaves plan mode; every mode whitelist keeps it. */
const EXIT_PLAN_TOOL = "ExitPlanMode";

/** Keys a new process picks up; a running process keeps the values it started with. */
const NEXT_TURN_KEYS: readonly LaunchPolicyKey[] = ["compactPercent", "mode", "veil", "skills"];

/**
 * Sorts changed keys by how Claude Code takes them: auto-compaction is applied to a running process through flag
 * settings, the rest wait for the next process. MCP keeps today's behaviour (servers are read at process start, no
 * restart is forced), so it is reported unsupported.
 */
export function classifyCcPolicy(changed: readonly LaunchPolicyKey[], running: boolean): PolicyApplyResult {
	const live: LaunchPolicyKey[] = [];
	const nextTurn: LaunchPolicyKey[] = [];
	const unsupported: LaunchPolicyKey[] = [];
	for (const key of changed) {
		if (key === "autoCompaction") (running ? live : nextTurn).push(key);
		else if (NEXT_TURN_KEYS.includes(key)) nextTurn.push(key);
		else unsupported.push(key);
	}
	return { live, nextTurn, unsupported };
}

/** Flag settings for compaction; the same object goes to `options.settings` and to `applyFlagSettings`. */
export function ccCompactionSettings(policy: LaunchPolicy): { autoCompactEnabled: boolean } {
	return { autoCompactEnabled: policy.autoCompaction };
}

/** The threshold variable; nothing when compaction is off or the threshold is the whole window. */
export function ccCompactionEnv(policy: LaunchPolicy): Record<string, string> {
	if (!policy.autoCompaction || policy.compactPercent >= 100) return {};
	return { [CC_AUTOCOMPACT_PCT_ENV]: String(policy.compactPercent) };
}

/**
 * Routes a native-login run through the local veil relay. Not on a Bambao gateway (that route is masked already) and
 * not when an endpoint is set already (an agent profile's custom base URL must keep working). No token is set: the
 * login's own credentials pass through the relay.
 */
export function ccVeilEnv(policy: LaunchPolicy, route: { native: boolean; currentBaseUrl: string | undefined }): Record<string, string> {
	if (!route.native || route.currentBaseUrl) return {};
	const url = veilBaseUrl(policy, "anthropic");
	return url ? { ANTHROPIC_BASE_URL: url } : {};
}

/** The native tool list narrowed to the mode's whitelist (canonical names); no whitelist keeps the list. */
export function ccModeTools(tools: readonly string[], mode: ModePolicy | null): string[] {
	const allowed = mode?.tools ?? [];
	if (!allowed.length) return [...tools];
	return tools.filter((name) => name === EXIT_PLAN_TOOL || modeAllows(allowed, canonicalTool(name, {}).name));
}

export interface CcPromptParts {
	mode: ModePolicy | null;
	/** Plugin context sections and guidelines (Bambao's static context). */
	staticContext: string;
	/** Instructions that describe where the chat's files live (another device); kept in every compose mode. */
	environment: string;
	cwd: string;
}

const joined = (parts: readonly string[]): string => parts.map((p) => p.trim()).filter(Boolean).join("\n\n");
const cwdLine = (cwd: string): string => `# Environment\nWorking directory: ${cwd}`;

/**
 * The system prompt for a mode: no mode or "append" keeps Claude Code's preset and appends; "replace" swaps the preset
 * for the mode, Bambao's context and the working directory; "strict" keeps only the mode and the working directory.
 */
export function ccSystemPrompt(parts: CcPromptParts): NonNullable<Options["systemPrompt"]> {
	const { mode, staticContext, environment, cwd } = parts;
	const body = mode?.prompt.trim() ?? "";
	if (!mode || !body || mode.compose === "append") {
		return { type: "preset", preset: "claude_code", append: joined([body, staticContext, environment]), snapshot: false } as never;
	}
	if (mode.compose === "replace") return joined([body, staticContext, environment, cwdLine(cwd)]);
	return joined([body, environment, cwdLine(cwd)]);
}

/** Whether the prompt needs Bambao's static context (strict mode drops it, so it is not collected). */
export function ccNeedsStaticContext(mode: ModePolicy | null): boolean {
	return !mode?.prompt.trim() || mode.compose !== "strict";
}

/** The `plugins` option for a generated skills plugin folder. */
export function ccPluginsOption(pluginDir: string | undefined): Pick<Options, "plugins"> {
	return pluginDir ? { plugins: [{ type: "local", path: pluginDir, skipMcpDiscovery: true }] } : {};
}
