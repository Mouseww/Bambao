import type { ChatMessage } from "@bambao/protocol";
import { describe, expect, it } from "vitest";
import { PARALLEL_REPLY_SYSTEM, parallelReplyPrompt, replyAsMain } from "../src/ask/parallel-reply.ts";
import type { AskContext, AskModel, AskStream } from "../src/ask/service.ts";

const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
const messages = [
	{ role: "user", content: "migrate the db", timestamp: 1 },
	{ role: "assistant", content: [{ type: "text", text: "Running migration 0012 now" }], provider: "p", model: "m", usage, stopReason: "stop", timestamp: 2 },
] as unknown as ChatMessage[];

function model(text: string, hang = false) {
	const seen: { context: AskContext; signal: AbortSignal }[] = [];
	const m: AskModel = {
		ref: { provider: "gw", id: "small" },
		stream(context, signal): AskStream {
			seen.push({ context, signal });
			return {
				async *[Symbol.asyncIterator]() {
					if (hang) await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
				},
				async result() {
					return signal.aborted ? { stopReason: "aborted", content: [] } : { stopReason: "stop", content: [{ type: "text", text }] };
				},
			};
		},
	};
	return { m, seen };
}

describe("parallel reply", () => {
	it("answers from the conversation as it stands and says whether the real agent is busy", async () => {
		const { m, seen } = model("I am running migration 0012.");
		const before = JSON.stringify(messages);
		const text = await replyAsMain({ model: m, messages, busy: true, from: "subagent scout", question: "what are you doing?" });
		expect(text).toBe("I am running migration 0012.");
		const prompt = seen[0]!.context.messages[0]!.content as string;
		expect(prompt).toContain("Running migration 0012 now");
		expect(prompt).toContain("<status>working");
		expect(prompt).toContain("Question from subagent scout:\nwhat are you doing?");
		expect(seen[0]!.context.systemPrompt).toBe(PARALLEL_REPLY_SYSTEM);
		// A copy that cannot act: no tools are offered, and the record it read is untouched.
		expect(seen[0]!.context.tools).toBeUndefined();
		expect(JSON.stringify(messages)).toBe(before);
	});

	it("marks an idle agent as idle", () => {
		expect(parallelReplyPrompt({ messages, busy: false, from: "x", question: "q" })).toContain("<status>idle");
	});

	it("stops when the asker gives up, and never invents an answer from nothing", async () => {
		const stopper = new AbortController();
		const { m } = model("", true);
		const pending = replyAsMain({ model: m, messages, busy: true, from: "x", question: "q", signal: stopper.signal });
		stopper.abort();
		await expect(pending).rejects.toThrow();
		expect(await replyAsMain({ model: model("   ").m, messages, busy: false, from: "x", question: "q" })).toBe("(no answer)");
	});
});
