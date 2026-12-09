// The grey line under a finished tool call: only what the call and its result plainly say.
import { describe, expect, it } from "vitest";
import { toolNote, type ToolNoteInput } from "../src/lib/toolNote.ts";

const base: ToolNoteInput = { name: "bash", args: {}, text: "", isError: false, cut: false, done: true };
const note = (over: Partial<ToolNoteInput>, lang: "zh" | "en" = "zh") => toolNote({ ...base, ...over }, lang);

describe("toolNote", () => {
	it("says nothing until the result is there, and for tools without a rule", () => {
		expect(note({ done: false })).toBeUndefined();
		expect(note({ name: "todo_write", text: "ok" })).toBeUndefined();
		expect(note({ name: "web_fetch", text: "HTTP 200" })).toBeUndefined();
	});

	it("command: exit code 0 and the last line of the output", () => {
		expect(note({ text: " Test Files  37 passed (37)\n      Tests  211 passed (211)\n" })).toBe("退出码 0 · 最后一行：Tests 211 passed (211)");
		expect(note({ text: "" })).toBe("退出码 0 · 无输出");
		expect(note({ text: "a\nb" }, "en")).toBe("exit code 0 · last line: b");
	});

	it("command: a cut output has lost its end, so no last line is quoted", () => {
		expect(note({ text: "first\nsecond", cut: true })).toBe("退出码 0 · 输出已截断");
	});

	it("any failure: 失败 plus the first error line; a shell exit code when the text carries one", () => {
		expect(note({ isError: true, text: "Traceback (most recent call last):\n  File x\nAssertionError" })).toBe("失败 · Traceback (most recent call last):");
		expect(note({ isError: true, text: "boom\n\nCommand exited with code 2" })).toBe("失败 · 退出码 2 · boom");
		expect(note({ isError: true, text: "Command exited with code 1" })).toBe("失败 · 退出码 1");
		expect(note({ name: "read", isError: true, text: "ENOENT: no such file" })).toBe("失败 · ENOENT: no such file");
		expect(note({ isError: true, text: "" }, "en")).toBe("Failed");
	});

	it("long lines are clipped", () => {
		expect(note({ text: "x".repeat(300) })!.length).toBeLessThan(110);
	});

	it("edit: lines added and removed as the model asked for them, in either argument style", () => {
		expect(note({ name: "edit", args: { path: "a.ts", oldText: "a\nb", newText: "a\nb\nc\nd" } })).toBe("+4 −2 行");
		expect(note({ name: "edit", args: { path: "a.ts", edits: [{ oldText: "x", newText: "y\nz" }, { oldText: "p", newText: "q" }] } })).toBe("+3 −2 行");
		expect(note({ name: "Edit", args: { file_path: "a.ts", old_string: "x", new_string: "y" } }, "en")).toBe("+1 −1 lines");
		expect(note({ name: "edit", args: { path: "a.ts" } })).toBeUndefined();
	});

	it("write and read", () => {
		expect(note({ name: "write", args: { path: "a.md", content: "1\n2\n3\n" } })).toBe("3 行");
		expect(note({ name: "write", args: { path: "a.md", content: "" } })).toBeUndefined();
		expect(note({ name: "read", args: { path: "/src/lib/a.ts" }, text: "..." })).toBe("/src/lib/a.ts");
	});

	it("search: how many matches and where the first one is; none says so", () => {
		expect(note({ name: "grep", text: "src/agent.ts:617: return x\nsrc/b.ts:3: y" })).toBe("2 处匹配 · src/agent.ts:617");
		expect(note({ name: "grep", text: "No matches found" })).toBe("无匹配");
		expect(note({ name: "grep", text: "" })).toBe("无匹配");
		expect(note({ name: "grep", text: "a.ts:1: x\nb.ts:2: y", cut: true })).toContain("≥2");
		expect(note({ name: "find", text: "a\nb\nc" })).toBe("3 项");
	});

	it("browser_fetch: status, title and size", () => {
		const page = "HTTP 200 text/html https://x.test/\n标题：argparse 教程\n\n" + "字".repeat(1234);
		expect(note({ name: "browser_fetch", text: page })).toBe("HTTP 200 · 「argparse 教程」 · 1,234 字");
		const long = "HTTP 200 text/html https://x.test/\n\n正文\n\n[已截断：共 52000 字，从 offset=8000 继续读取]";
		expect(note({ name: "browser_fetch", text: long })).toBe("HTTP 200 · 52,000 字，已截断");
		expect(note({ name: "browser_fetch", text: "HTTP 404 text/plain https://x.test/\n\nnope" })).toContain("HTTP 404");
		expect(note({ name: "browser_fetch", text: "请求失败：https://x.test/（ECONNREFUSED）" })).toBeUndefined();
	});
});
