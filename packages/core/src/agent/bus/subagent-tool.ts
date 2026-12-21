import type { PluginTool } from "@bambao/plugin-sdk";
import type { SubagentRuntime } from "@bambao/subagents";
import type { PromptDelivery, UserInput } from "../types.ts";

interface Prompting {
	prompt(input: UserInput, delivery: PromptDelivery): Promise<unknown>;
}

/**
 * Bambao's `subagent` tool for a runtime that reaches tools over the tool bus. Subagents belong to the workbench,
 * not to one runtime: every runtime gets the same tool, limits, panel and agent definitions. A finished background
 * run comes back as a queued message, because only PI has a native way to wake the model up.
 * Not offered when the chat's files live on another machine: the agents would work on the wrong disk.
 */
export function subagentBusTool(subagents: SubagentRuntime | undefined, session: Prompting, peer: unknown): PluginTool | undefined {
	if (!subagents || peer) return undefined;
	return subagents.busTool((message) => {
		void session.prompt({ text: message.content }, "followUp").catch(() => undefined);
	}) as unknown as PluginTool;
}
