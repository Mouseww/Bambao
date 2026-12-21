// Read-only views over a PI session branch, typed structurally so tests can build branches by hand.

export interface TextBlock {
	type: string;
	text?: string;
}

export interface BranchMessage {
	role: string;
	content?: string | readonly TextBlock[];
	toolName?: string;
	details?: unknown;
	isError?: boolean;
}

export interface BranchEntry {
	type: string;
	id: string;
	message?: BranchMessage;
	firstKeptEntryId?: string;
}

/** Plain text of a message: string content as is, text blocks joined. Images and tool calls are skipped. */
export function messageText(message: BranchMessage): string {
	const { content } = message;
	if (typeof content === "string") return content;
	if (!content) return "";
	return content
		.filter((b) => b.type === "text" && typeof b.text === "string")
		.map((b) => b.text as string)
		.join("\n");
}

/** Index of the newest compaction entry, or -1. */
export function lastCompactionIndex(branch: readonly BranchEntry[]): number {
	return branch.findLastIndex((e) => e.type === "compaction");
}
