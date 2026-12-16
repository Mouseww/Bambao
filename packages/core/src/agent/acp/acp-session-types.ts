// Constants and option shapes of an ACP session (split from acp-session.ts).
import type { ChatMessage, ModelRef } from "@bambao/protocol";
import type { RuntimeCapabilities, RuntimeServices, SessionInit } from "../types.ts";

/** What every ACP session offers before the agent says more; `AcpSession.capabilities` refines compaction and the system prompt. */
export const ACP_CAPABILITIES: RuntimeCapabilities = {
	steering: false,
	followUpQueue: true,
	compaction: "none",
	fork: false,
	treeNavigation: false,
	rewind: false,
	deleteMessage: false,
	thinkingLevels: [],
	images: true,
	liveToolListChange: false,
	systemPromptReplace: "none",
	contextBreakdown: false,
	permissionModes: ["default", "acceptEdits", "plan", "bypassPermissions", "auto"],
	nativeTools: ["exec", "read", "edit", "write", "search", "fetch", "todo"],
};

/** The agent picks the model from its own configuration when none is named. */
export const ACP_DEFAULT_MODEL = "default";
/** Model provider of an ACP agent's own models (anything else is a gateway id). */
export const ACP_PROVIDER = "acp";
export const PROTOCOL_VERSION = 1;
/** Name of the tool bus' MCP server as the agent sees it. */
export const MCP_NAME = "bambao";

/** What to run for one ACP agent, resolved from its profile or preset. */
export interface AcpAgentSpec {
	id: string;
	name: string;
	command: string;
	args: string[];
	/** Oldest CLI version that is supported; the probe reports an older one as unavailable. */
	minVersion?: string;
	/** Command that upgrades the CLI, for the hint. */
	updateHint?: string;
	/** Environment for the agent process (already includes the user's own and the profile's). */
	env: Record<string, string | undefined>;
}

export interface AcpSessionOptions {
	id: string;
	cwd: string;
	init: SessionInit;
	services: RuntimeServices;
	spec: AcpAgentSpec;
	model: ModelRef;
	/** The agent's session id, when resuming. */
	sessionId?: string;
	history?: ChatMessage[];
	name?: string;
	/** The agent reported the models it offers. */
	onModels?(models: { id: string; name: string; contextWindow?: number }[]): void;
}
