import { describe, expect, it } from "vitest";
import { withReferenceNote } from "@bambao/protocol";
import { transcriptHistory } from "../src/agent/claude-code/cc-history.ts";
import { titleWithoutNote } from "../src/images.ts";

const row = (uuid: string, parentUuid: string | null, type: string, content: unknown, extra: object = {}) =>
	JSON.stringify({ uuid, parentUuid, type, timestamp: "2026-01-01T00:00:00Z", message: { content }, ...extra });

describe("Claude Code history", () => {
	it("reads across a compaction and leaves rewound branches out", () => {
		const file = [
			row("u1", null, "user", "first question"),
			row("a1", "u1", "assistant", [{ type: "text", text: "first answer" }]),
			row("x1", "a1", "user", "rewound away"),
			row("b", null, "system", undefined, { subtype: "compact_boundary", logicalParentUuid: "a1" }),
			row("s", "b", "user", "what happened so far", { isCompactSummary: true }),
			row("u2", "s", "user", "second question"),
			row("side", "u2", "assistant", [{ type: "text", text: "subagent" }], { isSidechain: true }),
			row("a2", "u2", "assistant", [{ type: "text", text: "second answer" }]),
			"{ half a line",
		].join("\n");
		const out = transcriptHistory(file) as { role: string; content?: unknown; summary?: string }[];
		expect(out.map((m) => m.role)).toEqual(["user", "assistant", "compactionSummary", "user", "assistant"]);
		expect(out[0]!.content).toBe("first question");
		expect(out[2]!.summary).toBe("what happened so far");
		expect(JSON.stringify(out)).not.toContain("rewound");
		expect(JSON.stringify(out)).not.toContain("subagent");
	});

	it("is empty for an empty file", () => {
		expect(transcriptHistory("")).toEqual([]);
	});
});

describe("title of a chat that referenced others", () => {
	const chats = [{ id: "1", title: "Market" }];
	it("uses the typed words, else the referenced chat", () => {
		expect(titleWithoutNote(withReferenceNote("go on", chats))).toBe("go on");
		expect(titleWithoutNote(withReferenceNote("", chats))).toBe("Market");
	});
});
