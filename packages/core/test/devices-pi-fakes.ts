// Fake PI models and streams shared by the device-model tests.
import { type Api, type AssistantMessage, type AssistantMessageEventStream, createAssistantMessageEventStream, type Model } from "@earendil-works/pi-ai";

export const model = (provider: string, id: string, extra: Partial<Model<Api>> = {}): Model<Api> =>
	({ provider, id, name: `${id} name`, api: "openai-completions", baseUrl: "http://x", reasoning: true, input: ["text", "image"], contextWindow: 1000, maxTokens: 100, cost: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 0.2 }, ...extra }) as Model<Api>;

export const reply = (text: string, extra: Partial<AssistantMessage> = {}): AssistantMessage => ({
	role: "assistant",
	content: text ? [{ type: "text", text }] : [],
	api: "openai-completions",
	provider: "gw",
	model: "m1",
	usage: { input: 3, output: 4, cacheRead: 0, cacheWrite: 0, totalTokens: 7, cost: { input: 0.1, output: 0.2, cacheRead: 0, cacheWrite: 0, total: 0.3 } },
	stopReason: "stop",
	timestamp: 1,
	...extra,
});

/** A model stream that says `text` in one delta. */
export function textStream(text: string): AssistantMessageEventStream {
	const s = createAssistantMessageEventStream();
	const partial = reply("");
	queueMicrotask(() => {
		s.push({ type: "start", partial });
		const withBlock = { ...partial, content: [{ type: "text" as const, text: "" }] };
		s.push({ type: "text_start", contentIndex: 0, partial: withBlock });
		s.push({ type: "text_delta", contentIndex: 0, delta: text, partial: withBlock });
		s.push({ type: "text_end", contentIndex: 0, content: text, partial: withBlock });
		s.push({ type: "done", reason: "stop", message: reply(text) });
		s.end();
	});
	return s;
}
