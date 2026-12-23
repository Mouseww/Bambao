import { describe, expect, it } from "vitest";
import { type SessionSummary, withAttachmentNote, withReferenceNote } from "@bambao/protocol";
import { addChats, chatCandidates, chatTrigger, takeReferences, typedText } from "../src/lib/chat-refs.ts";

const chat = (id: string, over: Partial<SessionSummary> = {}) => ({ id, name: `chat ${id}`, firstMessage: "", workspaceId: "w", messageCount: 2, archived: false, modified: `2026-01-0${id}`, ...over }) as SessionSummary;

describe("chatTrigger", () => {
	it("opens on # after the start or a space", () => {
		expect(chatTrigger("#", 1)).toEqual({ query: "", start: 0 });
		expect(chatTrigger("see #插件", 7)).toEqual({ query: "插件", start: 4 });
	});
	it("stays shut for headings, spaces and words with # inside", () => {
		expect(chatTrigger("## ", 3)).toBeNull();
		expect(chatTrigger("##", 2)).toBeNull();
		expect(chatTrigger("a#b", 3)).toBeNull();
		expect(chatTrigger("#a b", 4)).toBeNull();
	});
});

describe("chatCandidates", () => {
	const all = [chat("1"), chat("2"), chat("3", { workspaceId: "other" }), chat("4", { archived: true }), chat("5", { messageCount: 0 }), chat("6")];
	const scope = { workspaceId: "w", currentId: "6", taken: [] };
	it("offers other chats of the workspace, newest first, by title", () => {
		expect(chatCandidates(all, scope, "").map((s) => s.id)).toEqual(["2", "1"]);
		expect(chatCandidates(all, scope, "CHAT 1").map((s) => s.id)).toEqual(["1"]);
		expect(chatCandidates(all, { ...scope, taken: [{ id: "2", title: "" }] }, "").map((s) => s.id)).toEqual(["1"]);
		expect(chatCandidates(all, { ...scope, workspaceId: undefined }, "")).toEqual([]);
	});
});

describe("references in a message", () => {
	const chats = [{ id: "a", title: "A" }];
	it("turns a message put back into the box into text and chips", () => {
		expect(takeReferences(withReferenceNote("go on", chats))).toEqual({ text: "go on", chats });
		expect(takeReferences("plain")).toEqual({ text: "plain", chats: [] });
		const withFile = withAttachmentNote(withReferenceNote("go on", chats), [{ name: "f.pdf", size: 1, path: "/t/f.pdf" }]);
		expect(takeReferences(withFile).text).toBe(withAttachmentNote("go on", [{ name: "f.pdf", size: 1, path: "/t/f.pdf" }]));
	});
	it("shows only what was typed on one line, else the chat names", () => {
		expect(typedText(withReferenceNote("go on", chats))).toBe("go on");
		expect(typedText(withReferenceNote("", chats))).toBe("#A");
	});
	it("does not add a chat twice", () => {
		expect(addChats(chats, chats)).toEqual(chats);
	});
});
