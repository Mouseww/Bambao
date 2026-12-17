import type { AssistantMessage } from "@earendil-works/pi-ai";
import { describe, expect, it } from "vitest";
import { PartialBuilder } from "../src/devices/partial.ts";

const start = (): AssistantMessage => ({
	role: "assistant",
	content: [],
	api: "bambao-device",
	provider: "device:b",
	model: "openai/gpt",
	usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
	stopReason: "pending",
	timestamp: 1,
});

describe("PartialBuilder", () => {
	it("rebuilds text and thinking from start, deltas and end", () => {
		const b = new PartialBuilder(start());
		b.apply({ type: "thinking_start", contentIndex: 0 });
		b.apply({ type: "thinking_delta", contentIndex: 0, delta: "hm" });
		const mid = b.apply({ type: "thinking_delta", contentIndex: 0, delta: "m" });
		expect(mid.content[0]).toEqual({ type: "thinking", thinking: "hmm" });
		b.apply({ type: "thinking_end", contentIndex: 0, content: "hmm." });
		b.apply({ type: "text_start", contentIndex: 1 });
		b.apply({ type: "text_delta", contentIndex: 1, delta: "Hel" });
		b.apply({ type: "text_delta", contentIndex: 1, delta: "lo" });
		const end = b.apply({ type: "text_end", contentIndex: 1, content: "Hello!" });
		expect(end.content).toEqual([
			{ type: "thinking", thinking: "hmm." },
			{ type: "text", text: "Hello!" },
		]);
		// Earlier snapshots are left as they were.
		expect(mid.content).toHaveLength(1);
		expect(mid.content[0]).toEqual({ type: "thinking", thinking: "hmm" });
	});

	it("keeps a redacted thinking block given at start", () => {
		const b = new PartialBuilder(start());
		const m = b.apply({ type: "thinking_start", contentIndex: 0, block: { type: "thinking", thinking: "", redacted: true, thinkingSignature: "opaque" } });
		expect(m.content[0]).toEqual({ type: "thinking", thinking: "", redacted: true, thinkingSignature: "opaque" });
		const end = b.apply({ type: "thinking_end", contentIndex: 0, content: "" });
		expect(end.content[0]).toMatchObject({ redacted: true, thinkingSignature: "opaque" });
	});

	it("rebuilds a tool call: id and name from the start block, arguments parsed while streaming, final call at end", () => {
		const b = new PartialBuilder(start());
		b.apply({ type: "toolcall_start", contentIndex: 0, block: { type: "toolCall", id: "call_1", name: "read", arguments: {} } });
		const a = b.apply({ type: "toolcall_delta", contentIndex: 0, delta: '{"path": "src/a' });
		expect(a.content[0]).toMatchObject({ type: "toolCall", id: "call_1", name: "read", arguments: { path: "src/a" } });
		const c = b.apply({ type: "toolcall_delta", contentIndex: 0, delta: '.ts", "limit": 5' });
		expect(c.content[0]).toMatchObject({ arguments: { path: "src/a.ts", limit: 5 } });
		const done = b.apply({ type: "toolcall_end", contentIndex: 0, toolCall: { type: "toolCall", id: "call_1", name: "read", arguments: { path: "src/a.ts", limit: 50 } } });
		expect(done.content[0]).toEqual({ type: "toolCall", id: "call_1", name: "read", arguments: { path: "src/a.ts", limit: 50 } });
	});

	it("keeps the last arguments while the text so far parses to nothing", () => {
		const b = new PartialBuilder(start());
		b.apply({ type: "toolcall_start", contentIndex: 0, block: { type: "toolCall", id: "c", name: "x", arguments: { q: 1 } } });
		const m = b.apply({ type: "toolcall_delta", contentIndex: 0, delta: "{" });
		expect(m.content[0]).toMatchObject({ arguments: { q: 1 } });
	});

	it("does not change the start message it was given", () => {
		const s = start();
		const b = new PartialBuilder(s);
		b.apply({ type: "text_start", contentIndex: 0 });
		expect(s.content).toEqual([]);
	});
});
