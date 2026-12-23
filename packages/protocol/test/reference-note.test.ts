import { describe, expect, it } from "vitest";
import { promptMarks, splitAttachmentNote, splitReferenceNote, withAttachmentNote, withReferenceNote } from "../src/index.ts";

const chats = [{ id: "abc-1", title: "Plugin [v2]\nmarket" }];

describe("reference note", () => {
	it("round-trips, alone or with attachments", () => {
		const sent = withAttachmentNote(withReferenceNote("go on", chats), [{ name: "a.pdf", size: 3, path: "/tmp/a.pdf" }]);
		const attached = splitAttachmentNote(sent);
		expect(attached.files).toHaveLength(1);
		expect(splitReferenceNote(attached.text)).toEqual({ text: "go on", chats: [{ id: "abc-1", title: "Plugin [v2] market" }] });
		expect(splitReferenceNote(withReferenceNote("", chats)).text).toBe("");
	});

	it("leaves ordinary text alone", () => {
		expect(withReferenceNote("hi", [])).toBe("hi");
		expect(splitReferenceNote("hi")).toEqual({ text: "hi", chats: [] });
	});

	it("is not part of a timeline entry", () => {
		const content = withReferenceNote("go on", chats);
		expect(promptMarks([{ role: "user", content, timestamp: 1 }])[0]!.text).toBe("go on");
	});
});
