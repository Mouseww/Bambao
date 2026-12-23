import { type ChatMessage, renderTranscript } from "@bambao/protocol";

export { renderTranscript, type TranscriptBudget } from "@bambao/protocol";

const TOOL_RESULT_CHARS = 300;
const TOTAL_CHARS = 40_000;
export const HANDOFF_TAG = "previous_conversation";

/**
 * Plain-text transcript for continuing a conversation in another runtime. Keeps the most recent part when it
 * is too long. Returns "" when there is nothing to carry over.
 */
export function buildHandoff(messages: ChatMessage[], from: string): string {
	const kept = renderTranscript(messages, { totalChars: TOTAL_CHARS, toolResultChars: TOOL_RESULT_CHARS });
	if (kept.length === 0) return "";
	return [`This conversation was started in ${from} and is being continued here. Treat it as earlier context; do not repeat the work already done.`, "", ...kept].join("\n");
}

/** Wraps a handoff for the model-facing context of the first turn. */
export function handoffBlock(handoff: string): string {
	return `<${HANDOFF_TAG}>\n${handoff}\n</${HANDOFF_TAG}>`;
}
