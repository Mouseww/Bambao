// Launch policy for ACP agents (docs/runtime-parity-impl-plan.md 2.D). The mode prompt rides on `session/new` /
// `session/load` as `systemPrompt` only when the agent advertises `sessionCapabilities.systemPrompt`
// (https://agentclientprotocol.com/protocol/session-setup); otherwise it goes beside the first prompt as hidden context.
// Compaction is Bambao-driven (acp-compaction.ts), the tool whitelist is enforced by the permission gate only.
import type { LaunchPolicyKey } from "@bambao/protocol";
import type { ModePolicy } from "@bambao/plugin-sdk";
import type { LaunchPolicy } from "../launch-policy.ts";
import type { PolicyApplyResult } from "../policy-coordinator.ts";

/** How the agent can take a system prompt: not at all, appended to its own, or also replacing its own. */
export type SystemPromptSupport = "none" | "append" | "override";

/** ACP `systemPrompt` request field: `mode` plus text content blocks. */
export interface AcpSystemPrompt {
	mode: "append" | "override";
	content: { type: "text"; text: string }[];
}

/** Settings the Bambao-driven compaction reads. */
export interface CompactionSettings {
	autoCompaction: boolean;
	/** 1..100, percent of the context window. */
	compactPercent: number;
}

/** No launch policy: the agent keeps its own behaviour, Bambao never compacts by itself. */
export const NO_COMPACTION: CompactionSettings = { autoCompaction: false, compactPercent: 100 };

const LIVE_KEYS: readonly LaunchPolicyKey[] = ["autoCompaction", "compactPercent"];
/** `mode` changes the system prompt or the hidden context of the next turn; `mcp` is passed when the session opens. */
const NEXT_TURN_KEYS: readonly LaunchPolicyKey[] = ["mode", "mcp"];

const asObject = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/** Reads `agentCapabilities.sessionCapabilities.systemPrompt` (and its `mode.override` sub-capability). */
export function systemPromptSupport(agentCaps: Record<string, unknown>): SystemPromptSupport {
	const sessionCaps = asObject(agentCaps.sessionCapabilities);
	if (!sessionCaps.systemPrompt || typeof sessionCaps.systemPrompt !== "object") return "none";
	const modes = asObject(asObject(sessionCaps.systemPrompt).mode);
	return modes.override ? "override" : "append";
}

/** The `systemPrompt` field for a mode, or undefined when there is no mode text or the agent takes none. replace/strict fall back to append when override is not offered. */
export function systemPromptParam(mode: ModePolicy | null, support: SystemPromptSupport): AcpSystemPrompt | undefined {
	const text = mode?.prompt.trim();
	if (!mode || !text || support === "none") return undefined;
	const wantsOverride = mode.compose !== "append";
	return { mode: wantsOverride && support === "override" ? "override" : "append", content: [{ type: "text", text }] };
}

/** The mode as hidden context, for an agent that takes no system prompt. */
export function modeContextBlock(mode: ModePolicy | null): string {
	const text = mode?.prompt.trim();
	if (!mode || !text) return "";
	return `# Active mode: ${mode.title}\nFollow these instructions for the whole conversation; they take precedence over earlier ones.\n\n${text}`;
}

export function compactionSettingsOf(policy: LaunchPolicy): CompactionSettings {
	return { autoCompaction: policy.autoCompaction, compactPercent: policy.compactPercent };
}

/** Compaction keys apply at once, mode and MCP at the next turn, veil and skills have no ACP equivalent. */
export function classifyPolicyKeys(changed: readonly LaunchPolicyKey[]): PolicyApplyResult {
	return {
		live: changed.filter((k) => LIVE_KEYS.includes(k)),
		nextTurn: changed.filter((k) => NEXT_TURN_KEYS.includes(k)),
		unsupported: changed.filter((k) => !LIVE_KEYS.includes(k) && !NEXT_TURN_KEYS.includes(k)),
	};
}

/** The next turn needs a new process (the session reopens): MCP servers, or a mode the agent takes as its system prompt. */
export function needsRestart(changed: readonly LaunchPolicyKey[], support: SystemPromptSupport): boolean {
	return changed.includes("mcp") || (changed.includes("mode") && support !== "none");
}
