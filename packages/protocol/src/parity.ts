// Which runtime supports which feature, for labels in the UI. Behaviour comes from RuntimeCapabilities.
import type { RuntimeKind, McpServerSpec } from "./index.ts";

/** Per-chat context handling. "freehand" is PI only. */
export type ContextMode = "auto" | "freehand";
export const CONTEXT_MODES: readonly ContextMode[] = ["auto", "freehand"];
export type ParitySupport = "full" | "partial" | "none";
/** "remote" is a chat driven on another device (follows that device's settings). */
export type ParityTarget = RuntimeKind | "remote";
export type ParityFeature =
	| "autoCompaction" | "compactThreshold" | "manualCompact" | "contextMode"
	| "modePrompt" | "modeTools" | "veil" | "skillsNative" | "mcp"
	| "rewind" | "fork" | "deleteMessage" | "steer" | "contextBreakdownExact"
	| "subscriptionLogin";

export const RUNTIME_PARITY: Record<ParityFeature, Record<ParityTarget, ParitySupport>> = {
	autoCompaction:        { pi: "full", "claude-code": "full", codex: "full", opencode: "full", acp: "partial", remote: "none" },
	compactThreshold:      { pi: "full", "claude-code": "partial", codex: "full", opencode: "partial", acp: "partial", remote: "none" },
	manualCompact:         { pi: "full", "claude-code": "full", codex: "full", opencode: "full", acp: "partial", remote: "none" },
	contextMode:           { pi: "full", "claude-code": "none", codex: "none", opencode: "none", acp: "none", remote: "none" },
	modePrompt:            { pi: "full", "claude-code": "full", codex: "full", opencode: "full", acp: "partial", remote: "none" },
	modeTools:             { pi: "full", "claude-code": "full", codex: "partial", opencode: "full", acp: "partial", remote: "none" },
	veil:                  { pi: "full", "claude-code": "full", codex: "full", opencode: "partial", acp: "none", remote: "none" },
	skillsNative:          { pi: "full", "claude-code": "full", codex: "full", opencode: "full", acp: "none", remote: "none" },
	mcp:                   { pi: "full", "claude-code": "full", codex: "full", opencode: "full", acp: "full", remote: "none" },
	rewind:                { pi: "full", "claude-code": "full", codex: "none", opencode: "none", acp: "none", remote: "none" },
	fork:                  { pi: "full", "claude-code": "full", codex: "none", opencode: "none", acp: "none", remote: "none" },
	deleteMessage:         { pi: "full", "claude-code": "none", codex: "none", opencode: "none", acp: "none", remote: "none" },
	steer:                 { pi: "full", "claude-code": "full", codex: "full", opencode: "full", acp: "none", remote: "none" },
	contextBreakdownExact: { pi: "full", "claude-code": "partial", codex: "none", opencode: "none", acp: "none", remote: "none" },
	subscriptionLogin:     { pi: "full", "claude-code": "none", codex: "none", opencode: "none", acp: "none", remote: "none" },
};

export const RUNTIME_LABEL: Record<RuntimeKind, string> = { pi: "PI", "claude-code": "Claude Code", codex: "Codex", opencode: "OpenCode", acp: "ACP" };

/** Display order of runtimes in parity labels. */
const PARITY_ORDER: readonly RuntimeKind[] = ["pi", "claude-code", "codex", "opencode", "acp"];

export function paritySupport(target: ParityTarget, feature: ParityFeature): ParitySupport {
	return RUNTIME_PARITY[feature]?.[target] ?? "none";
}

/** Runtimes with full or partial support, display order pi, claude-code, codex, opencode, acp. Drives "仅 PI、Claude Code 支持". */
export function supportedRuntimes(feature: ParityFeature): RuntimeKind[] {
	return PARITY_ORDER.filter((kind) => paritySupport(kind, feature) !== "none");
}

/** Keys of the launch policy; carried by `policy_pending`. */
export type LaunchPolicyKey = "autoCompaction" | "compactPercent" | "mode" | "veil" | "skills" | "mcp";

/** One server found in another tool's config (MCP import, screen 08). */
export interface McpImportCandidate {
	source: "claude-code" | "claude-project" | "codex" | "opencode" | "pi";
	/** Display path, `~` shortened. */
	sourcePath: string;
	name: string;
	spec: McpServerSpec;
	/** Display line, e.g. "npx @playwright/mcp" or the URL. */
	summary: string;
	/** A Bambao server with this name exists already ("已存在"). */
	exists: boolean;
}
