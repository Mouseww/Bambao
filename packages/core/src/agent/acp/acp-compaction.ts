// Bambao-driven compaction for ACP agents (docs/runtime-parity-design.md section 4): ACP has no compaction request, so
// Bambao asks the agent for a summary in a hidden turn, opens a new agent session and hands the summary over as hidden
// context. Triggered when `usage_update` shows the context over the threshold, or by the user.
import type { AssistantMessage, ChatMessage, SessionEvent } from "@bambao/protocol";
import type { CompactionSettings } from "./acp-policy.ts";

export type CompactionReason = "threshold" | "manual";

/** What the compaction needs from the session. */
export interface CompactionTarget {
	/** Agent name, for the handoff text. */
	agentName: string;
	/** Runs a turn that is not shown nor kept in the transcript; resolves with the agent's reply text. */
	summarize(prompt: string): Promise<string>;
	/** Opens a new agent session that gets `handoff` as hidden context with its first prompt. */
	startFresh(handoff: string): Promise<void>;
	messages(): ChatMessage[];
	replaceMessages(messages: ChatMessage[]): void;
	contextTokens(): number;
	emit(e: SessionEvent): void;
}

export const NOTHING_TO_COMPACT = "Nothing to compact";
/** Error message of a summary turn the user cancelled. */
export const ABORTED = "aborted";

const SUMMARY_PROMPT = [
	"Summarize the conversation so far for a handoff: the next session starts from your summary alone.",
	"Keep the user's goals and constraints, decisions made, files and code touched (with paths), commands run and their results, open problems and the next steps.",
	"Answer with the summary only; do not call tools.",
].join("\n");

/** True when Bambao should compact: auto-compaction on, a known window, and `used/size` at or over the threshold. */
export function overThreshold(settings: CompactionSettings, used: number, size: number): boolean {
	if (!settings.autoCompaction || size <= 0 || used <= 0) return false;
	return (used / size) * 100 >= settings.compactPercent;
}

export function summaryPrompt(instructions?: string): string {
	const extra = instructions?.trim();
	return extra ? `${SUMMARY_PROMPT}\nAlso: ${extra}` : SUMMARY_PROMPT;
}

/** Hidden context of the first prompt of the new session. */
export function compactionHandoff(summary: string, agentName: string): string {
	return [`The earlier part of this conversation with ${agentName} was compacted. Treat this summary as earlier context; do not repeat the work already done.`, "", summary].join("\n");
}

/** Marker in the transcript (the web shows a "compacted" divider for it). */
export function compactionSummaryMessage(summary: string, tokensBefore: number, timestamp: number): ChatMessage {
	return { role: "compactionSummary", summary, tokensBefore, timestamp };
}

/** Text of the assistant messages in `messages`. */
export function assistantText(messages: readonly ChatMessage[]): string {
	return messages
		.filter((m): m is AssistantMessage => m.role === "assistant")
		.flatMap((m) => m.content.map((c) => (c.type === "text" ? c.text : "")))
		.join("")
		.trim();
}

const errText = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** The whole flow; never rejects (the outcome reaches the UI as `compaction_end`). Returns whether it compacted. */
export async function runCompaction(target: CompactionTarget, reason: CompactionReason, instructions?: string): Promise<boolean> {
	target.emit({ type: "compaction_start", reason });
	const end = (fields: { aborted?: boolean; errorMessage?: string }) => target.emit({ type: "compaction_end", reason, aborted: fields.aborted ?? false, ...(fields.errorMessage ? { errorMessage: fields.errorMessage } : {}) });
	const before = target.messages();
	if (!before.some((m) => m.role === "user" || m.role === "assistant")) {
		end({ errorMessage: NOTHING_TO_COMPACT });
		return false;
	}
	// Read before the summary turn, which adds its own tokens to the context.
	const tokensBefore = target.contextTokens();
	try {
		const summary = await target.summarize(summaryPrompt(instructions));
		if (!summary) throw new Error("the agent returned an empty summary");
		await target.startFresh(compactionHandoff(summary, target.agentName));
		target.replaceMessages([...before, compactionSummaryMessage(summary, tokensBefore, Date.now())]);
		end({});
		return true;
	} catch (err) {
		const message = errText(err);
		end(message === ABORTED ? { aborted: true } : { errorMessage: `Compaction failed: ${message}` });
		return false;
	}
}
