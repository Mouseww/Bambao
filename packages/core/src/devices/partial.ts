// A's copy of the reply so far while another device streams it (docs/own-device-models-phase2.md §2): events cross
// the link without `partial`, so A rebuilds it from the `start` reply and the block events.
import { type AssistantMessage, parseStreamingJson, type TextContent, type ThinkingContent, type ToolCall } from "@earendil-works/pi-ai";
import type { WireUpdate } from "./pi-wire.ts";

type Block = AssistantMessage["content"][number];

const emptyText = (): TextContent => ({ type: "text", text: "" });
const emptyThinking = (): ThinkingContent => ({ type: "thinking", thinking: "" });
const emptyToolCall = (): ToolCall => ({ type: "toolCall", id: "", name: "", arguments: {} });

export class PartialBuilder {
	private current: AssistantMessage;
	/** Content index -> the tool-call arguments text received so far. */
	private readonly args = new Map<number, string>();

	constructor(start: AssistantMessage) {
		this.current = { ...start, content: [...start.content] };
	}

	get message(): AssistantMessage {
		return this.current;
	}

	/** Applies one block event and returns the new reply so far (a new object; earlier ones are left as they were). */
	apply(e: WireUpdate): AssistantMessage {
		const i = e.contentIndex;
		const at = this.current.content[i];
		switch (e.type) {
			case "text_start":
				return this.put(i, e.block?.type === "text" ? { ...e.block } : emptyText());
			case "thinking_start":
				return this.put(i, e.block?.type === "thinking" ? { ...e.block } : emptyThinking());
			case "toolcall_start":
				this.args.set(i, "");
				return this.put(i, e.block?.type === "toolCall" ? { ...e.block } : emptyToolCall());
			case "text_delta": {
				const block = at?.type === "text" ? at : emptyText();
				return this.put(i, { ...block, text: block.text + e.delta });
			}
			case "thinking_delta": {
				const block = at?.type === "thinking" ? at : emptyThinking();
				return this.put(i, { ...block, thinking: block.thinking + e.delta });
			}
			case "toolcall_delta": {
				const block = at?.type === "toolCall" ? at : emptyToolCall();
				const text = (this.args.get(i) ?? "") + e.delta;
				this.args.set(i, text);
				// Incomplete JSON parses to as much as is there; nothing parseable yet keeps the last arguments.
				const parsed = parseStreamingJson<ToolCall["arguments"]>(text);
				return this.put(i, { ...block, arguments: parsed && Object.keys(parsed).length ? parsed : block.arguments });
			}
			case "text_end": {
				const block = at?.type === "text" ? at : emptyText();
				return this.put(i, { ...block, text: e.content });
			}
			case "thinking_end": {
				const block = at?.type === "thinking" ? at : emptyThinking();
				return this.put(i, { ...block, thinking: e.content });
			}
			case "toolcall_end":
				this.args.delete(i);
				return this.put(i, { ...e.toolCall });
		}
	}

	private put(i: number, block: Block): AssistantMessage {
		const content = [...this.current.content];
		if (i >= 0 && i <= content.length) content[i] = block;
		else if (i > content.length) content.push(block);
		this.current = { ...this.current, content };
		return this.current;
	}
}
