import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChatMessage, ChoicePending } from "@bambao/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AskModel, AskReply, AskStream } from "../src/ask/service.ts";
import { AskStore } from "../src/ask/store.ts";
import { Supervisor, type SupervisorView } from "../src/ask/supervisor.ts";

const call = (name: string, args: Record<string, unknown>): AskReply => ({ stopReason: "toolUse", content: [{ type: "toolCall", id: "c1", name, arguments: args }] });

/** A model that answers each call with the next scripted reply. */
function scripted(replies: AskReply[]) {
	const prompts: string[] = [];
	const model: AskModel = {
		ref: { provider: "gw", id: "small" },
		stream(context): AskStream {
			prompts.push(String(context.messages[0]?.content));
			const reply = replies.shift() ?? { stopReason: "stop", content: [{ type: "text", text: "nothing to add" }] };
			return { async *[Symbol.asyncIterator]() {}, result: async () => reply };
		},
	};
	return { model, prompts };
}

let dir: string;
beforeEach(() => {
	vi.useFakeTimers();
	dir = mkdtempSync(join(tmpdir(), "watch-"));
});
afterEach(() => {
	vi.useRealTimers();
	rmSync(dir, { recursive: true, force: true });
});

function harness(replies: AskReply[]) {
	const { model, prompts } = scripted(replies);
	const store = new AskStore(() => dir);
	const view: SupervisorView = { isStreaming: false, queued: false };
	const instruct = vi.fn(async () => undefined);
	const answerChoice = vi.fn(async () => true);
	const supervisor = new Supervisor({
		store,
		model: () => model,
		messages: () => [{ role: "user", content: "hi", timestamp: 1 }] as unknown as ChatMessage[],
		view: () => view,
		instruct: (_id, text) => instruct.apply(null, [text] as never),
		askMain: async () => "fine",
		progress: () => "none",
		answerChoice,
		changed: () => {},
		delayMs: 10,
	});
	const tick = () => vi.advanceTimersByTimeAsync(20);
	const watch = () => store.get("s").watch;
	return { supervisor, store, view, instruct, answerChoice, prompts, tick, watch };
}

describe("Supervisor", () => {
	it("instructs the main agent, then finishes when the model says the goal is met", async () => {
		const h = harness([call("instruct_main", { text: "run the tests" }), call("finish", { status: "complete", summary: "all green" })]);
		h.supervisor.start("s", "fix the test");
		await h.tick();
		expect(h.instruct).toHaveBeenCalledWith("run the tests");
		expect(h.watch()).toMatchObject({ status: "active", rounds: 1 });
		h.supervisor.settled("s", false);
		await h.tick();
		expect(h.watch()).toMatchObject({ status: "complete", note: "all green", thinking: false });
		expect(h.prompts[1]).toContain("run the tests");
	});

	it("pauses when the user stops the main agent and waits for resume", async () => {
		const h = harness([call("instruct_main", { text: "go" }), call("instruct_main", { text: "again" })]);
		h.supervisor.start("s", "goal");
		await h.tick();
		h.supervisor.settled("s", true);
		await h.tick();
		expect(h.watch()?.status).toBe("paused");
		expect(h.instruct).toHaveBeenCalledTimes(1);
		h.supervisor.control("s", "resume");
		await h.tick();
		expect(h.instruct).toHaveBeenCalledTimes(2);
		h.supervisor.control("s", "stop");
		expect(h.watch()).toBeUndefined();
	});

	it("does not step while the main agent is busy", async () => {
		const h = harness([call("instruct_main", { text: "go" })]);
		h.view.isStreaming = true;
		h.supervisor.start("s", "goal");
		await h.tick();
		expect(h.instruct).not.toHaveBeenCalled();
		h.view.isStreaming = false;
		h.supervisor.settled("s", false);
		await h.tick();
		expect(h.instruct).toHaveBeenCalledTimes(1);
	});

	it("stops at the round limit and only offers to finish", async () => {
		const h = harness([call("instruct_main", { text: "one" }), call("instruct_main", { text: "two" })]);
		h.supervisor.start("s", "goal", 1);
		await h.tick();
		h.supervisor.settled("s", false);
		await h.tick();
		expect(h.instruct).toHaveBeenCalledTimes(1);
		expect(h.watch()?.status).toBe("limit");
	});

	it("hands back to the user after repeated failed runs", async () => {
		const h = harness([call("instruct_main", { text: "retry" }), call("instruct_main", { text: "retry" })]);
		h.view.error = "boom";
		h.supervisor.start("s", "goal");
		await h.tick();
		for (let i = 0; i < 2; i++) {
			h.supervisor.settled("s", false);
			await h.tick();
		}
		expect(h.watch()).toMatchObject({ status: "paused" });
		expect(h.watch()?.note).toContain("boom");
		expect(h.instruct).toHaveBeenCalledTimes(2);
	});

	it("answers the main agent's choice panel, or leaves it to the user", async () => {
		const pending = (id: string): ChoicePending => ({ id, sessionId: "s", at: 1, questions: [{ question: "Which?", options: [{ label: "A" }, { label: "B" }] }] });
		const h = harness([call("answer_question", { answers: ["B"] }), call("leave_to_user", { reason: "needs money" })]);
		h.view.isStreaming = true;
		h.supervisor.start("s", "goal");
		h.supervisor.choices([pending("q1")]);
		await h.tick();
		expect(h.answerChoice).toHaveBeenCalledWith("q1", [{ answer: "B", other: false }]);
		h.supervisor.choices([pending("q2")]);
		await h.tick();
		expect(h.answerChoice).toHaveBeenCalledTimes(1);
		expect(h.watch()?.log.at(-1)?.text).toContain("needs money");
	});

	it("takes up a panel that is still open when the goal starts or resumes", async () => {
		const question: ChoicePending = { id: "q1", sessionId: "s", at: 1, questions: [{ question: "Which?", options: [{ label: "A" }, { label: "B" }] }] };
		const h = harness([call("leave_to_user", { reason: "unsure" }), call("answer_question", { answers: ["A"] })]);
		h.view.isStreaming = true;
		h.supervisor.choices([question]);
		await h.tick();
		expect(h.prompts).toHaveLength(0);
		h.supervisor.start("s", "goal");
		await h.tick();
		expect(h.watch()?.log.at(-1)?.text).toContain("unsure");
		h.supervisor.control("s", "pause");
		h.supervisor.control("s", "resume");
		await h.tick();
		expect(h.answerChoice).toHaveBeenCalledWith("q1", [{ answer: "A", other: false }]);
	});

	it("says so when a question comes after the last instruction", async () => {
		const h = harness([call("instruct_main", { text: "go" })]);
		h.supervisor.start("s", "goal", 1);
		await h.tick();
		h.view.isStreaming = true;
		h.supervisor.choices([{ id: "q1", sessionId: "s", at: 1, questions: [{ question: "Which?", options: [{ label: "A" }, { label: "B" }] }] }]);
		await h.tick();
		expect(h.answerChoice).not.toHaveBeenCalled();
		expect(h.watch()?.log.at(-1)).toMatchObject({ kind: "note", text: expect.stringContaining("指令数已用完") });
	});

	it("comes back paused after a restart", () => {
		const h = harness([]);
		h.supervisor.start("s", "goal");
		const restarted = new Supervisor({ store: new AskStore(() => dir), model: () => undefined, messages: () => [], view: () => undefined, instruct: async () => undefined, askMain: async () => "", progress: () => "", answerChoice: async () => false, changed: () => {} });
		restarted.revive("s");
		expect(new AskStore(() => dir).get("s").watch?.status).toBe("paused");
	});
});
