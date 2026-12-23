import { describe, expect, it } from "vitest";
import type { PluginTool, PluginToolContext, WorkspaceChat } from "@bambao/plugin-sdk";
import type { ChatMessage } from "@bambao/protocol";
import plugin, { resolveChat } from "../src/index.ts";
import { findHits, OUTPUT_CHARS, renderOverview, renderTurns, terms, toTranscript } from "../src/transcript.ts";

const user = (text: string) => ({ role: "user", content: text, timestamp: 1 }) as ChatMessage;
const reply = (text: string) => ({ role: "assistant", content: [{ type: "text", text }], timestamp: 1 }) as unknown as ChatMessage;
const summary = (text: string) => ({ role: "compactionSummary", summary: text, tokensBefore: 0, timestamp: 1 }) as ChatMessage;

const talk = (n: number) => Array.from({ length: n }, (_, i) => [user(`question ${i + 1}`), reply(`answer ${i + 1}`)]).flat();
const chat = (id: string, title: string): WorkspaceChat => ({ id, title, modified: "2026-01-01T00:00:00Z", messageCount: 2, running: false });

describe("transcript", () => {
	it("groups a user message with everything that answered it", () => {
		const t = toTranscript([user("one"), reply("a"), reply("b"), summary("so far"), user("two")]);
		expect(t.turns).toHaveLength(2);
		expect(t.turns[0]).toEqual(["User: one", "Assistant: a", "Assistant: b", "Summary of earlier work: so far"]);
		expect(t.summary).toBe("so far");
	});

	it("leaves out what the session tools returned, so a remark is not found again in every chat that read it", () => {
		const result = (toolName: string) => ({ role: "toolResult", toolCallId: "c", toolName, content: [{ type: "text", text: "needle" }], isError: false, timestamp: 1 }) as ChatMessage;
		const t = toTranscript([user("q"), result("session_read"), result("mcp__bambao__session_search"), result("read")]);
		expect(findHits(t, terms("needle"), 10)).toHaveLength(1);
	});

	it("shows the summary and the last turns in the overview", () => {
		const text = renderOverview(toTranscript([summary("the plan"), ...talk(12)]));
		expect(text).toContain("the plan");
		expect(text).toContain("answer 12");
		expect(text).not.toContain("answer 7\n");
		expect(text).toContain("from=1..");
	});

	it("pages within the output budget and says where to go on", () => {
		const t = toTranscript(Array.from({ length: 5 }, () => [user("q"), reply("x".repeat(9_000))]).flat());
		const page = renderTurns(t, 1, 5);
		expect(page.length).toBeLessThan(OUTPUT_CHARS + 200);
		expect(page).toContain("Continue with from=3.");
		expect(renderTurns(t, 9, 5)).toContain("has 5 turns");
	});

	it("reads a turn larger than the budget part by part, and search names the part", () => {
		const t = toTranscript([user("start here"), reply("y".repeat(30_000)), reply("the needle"), user("next")]);
		const first = renderTurns(t, 1, 5);
		expect(first).toContain("start here");
		expect(first).toContain("part 1 of");
		expect(first).toContain("from=1 part=2");
		expect(first.length).toBeLessThan(OUTPUT_CHARS + 200);
		const [hit] = findHits(t, terms("needle"), 5);
		expect(renderTurns(t, hit!.turn, 1, hit!.part)).toContain("the needle");
		expect(renderTurns(t, 1, 1, 99)).toContain("no part 99");
	});

	it("clips the middle of a long turn in the overview", () => {
		const text = renderOverview(toTranscript([user("start here"), reply("y".repeat(60_000)), reply("the end")]));
		expect(text).toContain("start here");
		expect(text).toContain("the end");
		expect(text).toContain("omitted");
	});

	it("finds lines holding every word, newest first, in Chinese too", () => {
		const t = toTranscript([user("设计插件市场"), reply("插件分析器"), user("插件市场上线"), reply("ok")]);
		expect(findHits(t, terms("插件"), 10).map((h) => h.turn)).toEqual([2, 1, 1]);
		expect(findHits(t, terms("插件 市场"), 10).map((h) => h.turn)).toEqual([2, 1]);
		expect(findHits(t, terms("  "), 10)).toEqual([]);
	});
});

describe("resolveChat", () => {
	const chats = [chat("a1", "Plugin market"), chat("a2", "Plugin analyzer"), chat("a3", "Voice")];
	it("takes an id, an exact title or the only partial match", () => {
		expect(resolveChat(chats, "a2").id).toBe("a2");
		expect(resolveChat(chats, "plugin market").id).toBe("a1");
		expect(resolveChat(chats, "voi").id).toBe("a3");
	});
	it("refuses a chat outside the list or an unclear name", () => {
		expect(() => resolveChat(chats, "other")).toThrow(/No chat/);
		expect(() => resolveChat(chats, "plugin")).toThrow(/Several/);
	});
});

describe("tools", () => {
	async function load(histories: Record<string, ChatMessage[]>) {
		const tools = new Map<string, PluginTool>();
		const chats = Object.keys(histories).map((id) => chat(id, `chat ${id}`));
		await plugin.setup({ tools: { register: (t: PluginTool) => tools.set(t.name, t) }, sessions: { list: async () => chats, history: async (id: string) => histories[id]! } } as never);
		const run = async (name: string, params: object) => {
			const out = await tools.get(name)!.execute("1", params, undefined, undefined, { cwd: "/w", sessionId: "me" } as PluginToolContext);
			return (out.content[0] as { text: string }).text;
		};
		return { run };
	}

	it("searches the other chats of the workspace, never the current one", async () => {
		const { run } = await load({ me: [user("needle here")], other: [user("hay"), reply("needle there")] });
		const found = await run("session_search", { query: "needle" });
		expect(found).toContain("needle there");
		expect(found).not.toContain("needle here");
		await expect(run("session_read", { session: "me" })).rejects.toThrow(/No chat/);
	});

	it("reads a range of another chat", async () => {
		const { run } = await load({ other: talk(4) });
		const text = await run("session_read", { session: "other", from: 2, turns: 1 });
		expect(text).toContain("answer 2");
		expect(text).not.toContain("answer 3");
	});
});
