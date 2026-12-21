// Task anchor: after a compaction, the user's own words from the summarized part go back to the model verbatim.
// PI's summary paraphrases goals and constraints; long tasks drift when that paraphrase is all that is left.
import { type BranchEntry, lastCompactionIndex, messageText } from "./branch.ts";

export const ANCHOR_CUSTOM_TYPE = "bambao.taskAnchor";
const MAX_MESSAGE_CHARS = 2_000;
/** About 6k tokens of mixed Chinese and English. */
const MAX_TOTAL_CHARS = 12_000;

const HEADER = "The user's own messages from the part of this conversation that was summarized, verbatim, oldest first. They outrank the summary where the two differ.";

const clip = (text: string): string => (text.length > MAX_MESSAGE_CHARS ? `${text.slice(0, MAX_MESSAGE_CHARS)} [...]` : text);

/**
 * User messages that the newest compaction summarized away, oldest first. Only real user input: custom
 * messages (automations, plugin notices, FreeHand prompts) have their own role and are not collected.
 */
export function summarizedUserMessages(branch: readonly BranchEntry[]): string[] {
	const at = lastCompactionIndex(branch);
	const compaction = branch[at];
	if (!compaction) return [];
	const keptId = compaction.firstKeptEntryId;
	const keptIndex = keptId ? branch.findIndex((e) => e.id === keptId) : -1;
	// Entries before the first kept one were summarized; without a kept id everything before the compaction was.
	const end = keptIndex >= 0 && keptIndex < at ? keptIndex : at;
	const out: string[] = [];
	for (const entry of branch.slice(0, end)) {
		const m = entry.message;
		if (entry.type !== "message" || m?.role !== "user") continue;
		const text = messageText(m).trim();
		if (text) out.push(text);
	}
	return out;
}

/** The anchor text, or undefined when nothing was summarized. Over budget it keeps the first message and the newest ones. */
export function anchorText(messages: readonly string[]): string | undefined {
	const [first, ...rest] = messages.map(clip);
	if (first === undefined) return undefined;
	let budget = MAX_TOTAL_CHARS - first.length;
	const tail: string[] = [];
	for (const text of rest.toReversed()) {
		if (text.length > budget) break;
		budget -= text.length;
		tail.unshift(text);
	}
	const omitted = rest.length - tail.length;
	const lines = [first, ...(omitted > 0 ? [`[${omitted} earlier message(s) omitted]`] : []), ...tail];
	return [HEADER, ...lines.map((t, i) => `--- ${i + 1}\n${t}`)].join("\n\n");
}

export interface ContextMessage {
	role: string;
	[key: string]: unknown;
}

/** `messages` with the anchor placed right after the compaction summary; the same array when there is no summary. */
export function withAnchor<T extends ContextMessage>(messages: readonly T[], text: string, timestamp = Date.now()): T[] {
	const at = messages.findIndex((m) => m.role === "compactionSummary");
	if (at < 0) return [...messages];
	const anchor = { role: "custom", customType: ANCHOR_CUSTOM_TYPE, content: text, display: false, timestamp } as unknown as T;
	return [...messages.slice(0, at + 1), anchor, ...messages.slice(at + 1)];
}
