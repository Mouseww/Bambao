// The SDK's `getSessionMessages` starts at the last compaction, so reading a whole chat walks the transcript file instead.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { ChatMessage } from "@bambao/protocol";
import { findTranscriptDir } from "./cc-transfer.ts";
import { transcriptToMessages } from "./transcript.ts";

interface Entry {
	type?: string;
	uuid?: string;
	parentUuid?: string | null;
	/** Set on a compaction boundary, whose `parentUuid` is null: the entry it continues from. */
	logicalParentUuid?: string | null;
	isSidechain?: boolean;
	isMeta?: boolean;
	isCompactSummary?: boolean;
	timestamp?: string;
	message?: { content?: unknown };
}

const isToolResult = (e: Entry): boolean => e.type === "user" && Array.isArray(e.message?.content) && e.message.content.some((c: any) => c?.type === "tool_result");

function parse(text: string): Entry[] {
	const out: Entry[] = [];
	for (const line of text.split("\n")) {
		if (!line) continue;
		try {
			const e = JSON.parse(line) as Entry;
			if (e && typeof e === "object" && e.uuid && !e.isSidechain) out.push(e);
		} catch {
			// A line still being written.
		}
	}
	return out;
}

/** The entries of the branch that ends with the newest one, in file order; rewound branches are left out. */
function activeBranch(entries: readonly Entry[]): Entry[] {
	const byId = new Map(entries.map((e) => [e.uuid!, e]));
	const chain = new Set<string>();
	for (let e = entries.at(-1); e && !chain.has(e.uuid!); ) {
		chain.add(e.uuid!);
		const parent = e.parentUuid ?? e.logicalParentUuid;
		e = parent ? byId.get(parent) : undefined;
	}
	// Results of tools called in parallel hang off the chain as siblings.
	return entries.filter((e) => chain.has(e.uuid!) || (isToolResult(e) && chain.has(e.parentUuid ?? "")));
}

function summaryText(content: unknown): string {
	if (typeof content === "string") return content;
	return Array.isArray(content) ? content.map((c: any) => (c?.type === "text" ? String(c.text ?? "") : "")).join("") : "";
}

export function transcriptHistory(text: string): ChatMessage[] {
	const out: ChatMessage[] = [];
	let run: Entry[] = [];
	const flush = () => {
		out.push(...transcriptToMessages(run as never, "claude-code"));
		run = [];
	};
	for (const e of activeBranch(parse(text))) {
		if (e.isCompactSummary) {
			flush();
			out.push({ role: "compactionSummary", summary: summaryText(e.message?.content), tokensBefore: 0, timestamp: Date.parse(e.timestamp ?? "") || 0 } as ChatMessage);
		} else if (!e.isMeta && (e.type === "user" || e.type === "assistant")) run.push(e);
	}
	flush();
	return out;
}

/** Empty for a chat that has not sent anything yet. */
export async function readClaudeHistory(nativeId: string, cwd: string): Promise<ChatMessage[]> {
	const dir = await findTranscriptDir(nativeId, cwd);
	return dir ? transcriptHistory(await readFile(join(dir, `${nativeId}.jsonl`), "utf8")) : [];
}
