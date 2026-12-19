import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ASK_PROPOSAL_MAX_CHARS, ASK_PROPOSAL_MAX_PENDING, type AskState, type ChatMessage, type SessionEvent, parseAskCommand } from "@bambao/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderTranscript } from "../src/agent/handoff.ts";
import { ASK_AGENT_SYSTEM_PROMPT, ASK_SYSTEM_PROMPT, type AskContext, type AskModel, AskService, type AskStream, type AskStreamEvent, askPrompt } from "../src/ask/service.ts";
import { AskStore } from "../src/ask/store.ts";

const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
const conversation = [
	{ role: "user", content: "fix the login test", timestamp: 1 },
	{ role: "assistant", content: [{ type: "text", text: "I chose plan A" }], provider: "p", model: "m", usage, stopReason: "stop", timestamp: 2 },
] as unknown as ChatMessage[];

/** A model call the test drives: it records the context and streams the given pieces, or waits to be aborted. */
function fakeModel(pieces: string[], opts: { hang?: boolean; fail?: string } = {}) {
	const calls: { context: AskContext; signal: AbortSignal; args: unknown[] }[] = [];
	const model: AskModel = {
		ref: { provider: "gw", id: "small" },
		contextWindow: 1000,
		stream(context, signal, ...rest: unknown[]): AskStream {
			calls.push({ context, signal, args: rest });
			let aborted = false;
			return {
				async *[Symbol.asyncIterator](): AsyncIterator<AskStreamEvent> {
					for (const delta of pieces) yield { type: "text_delta", delta };
					if (opts.hang) {
						if (!signal.aborted) await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
						aborted = true;
					}
				},
				async result() {
					if (aborted) return { stopReason: "aborted", content: [] };
					if (opts.fail) return { stopReason: "error", errorMessage: opts.fail, content: [] };
					return { stopReason: "stop", content: [{ type: "text", text: pieces.join("") }] };
				},
			};
		},
	};
	return { model, calls };
}

let dir: string;
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "ask-"));
});
afterEach(() => {
	vi.useRealTimers();
	rmSync(dir, { recursive: true, force: true });
});

function harness(model: AskModel | undefined, messages: ChatMessage[] = conversation) {
	const store = new AskStore(() => dir, 50);
	const events: SessionEvent[] = [];
	const live = { messages };
	const service = new AskService({
		store,
		messages: () => live.messages,
		model: () => model,
		emit: (_id, e) => void events.push(e),
	});
	const settled = () => new Promise<AskState>((resolve) => {
		const check = () => {
			const last = [...events].reverse().find((e): e is Extract<SessionEvent, { type: "ask_update" }> => e.type === "ask_update");
			if (last && !last.ask.turns.some((t) => t.pending)) resolve(last.ask);
			else setTimeout(check, 1);
		};
		check();
	});
	return { store, service, events, live, settled };
}

describe("parseAskCommand", () => {
	it("takes the question after /btw and ignores other text", () => {
		expect(parseAskCommand("/btw why plan A?")).toBe("why plan A?");
		expect(parseAskCommand("  /btw  ")).toBe("");
		expect(parseAskCommand("/btwx no")).toBeUndefined();
		expect(parseAskCommand("hello /btw")).toBeUndefined();
	});
});

describe("renderTranscript", () => {
	it("keeps the newest lines within budget and marks the cut", () => {
		const many = Array.from({ length: 20 }, (_, i) => ({ role: "user", content: `message ${i} ${"x".repeat(50)}`, timestamp: i })) as unknown as ChatMessage[];
		const lines = renderTranscript(many, { totalChars: 200, toolResultChars: 10 });
		expect(lines[0]).toBe("[earlier messages omitted]");
		expect(lines.at(-1)).toContain("message 19");
		expect(lines.length).toBeLessThan(6);
	});
});

describe("askPrompt", () => {
	it("puts the conversation first, then earlier answered questions, then the question", () => {
		const text = askPrompt(conversation, [{ id: "1", question: "q1", answer: "a1", basedOn: 2, basedOnTurns: 2, at: 1 }], "q2");
		expect(text.indexOf("<conversation>")).toBe(0);
		expect(text).toContain("Assistant: I chose plan A");
		expect(text.indexOf("Q: q1\nA: a1")).toBeGreaterThan(text.indexOf("</conversation>"));
		expect(text.endsWith("q2")).toBe(true);
	});

	it("is identical for the same conversation, so the provider can cache it", () => {
		expect(askPrompt(conversation, [], "same")).toBe(askPrompt(conversation, [], "same"));
	});
});

describe("AskService", () => {
	it("keeps effort per thread and resolves it against the active model for each question", async () => {
		const { model, calls } = fakeModel(["ok"]);
		model.thinkingLevels = ["off", "medium", "high"];
		const h = harness(model);
		expect(h.service.state("s").effectiveThinking).toBe("medium");
		h.service.setThinking("s", "high");
		await h.service.send("s", "first");
		await h.settled();
		expect(calls[0]?.args).toEqual(["high"]);
		h.service.clear("s");
		expect(new AskStore(() => dir).get("s").thinking).toBe("high");
		expect(h.service.state("other").thinking).toBeUndefined();
		h.service.setThinking("s", "off");
		model.thinkingLevels = ["low", "high"];
		expect(h.service.state("s").effectiveThinking).toBe("low");
		await h.service.send("s", "required");
		await h.settled();
		expect(calls[1]?.args).toEqual(["low"]);
		model.thinkingLevels = ["off"];
		h.service.setThinking("s", null);
		await h.service.send("s", "plain");
		await h.settled();
		expect(calls[2]?.args).toEqual([]);
	});

	it("streams an answer, saves it, and never passes tools", async () => {
		const { model, calls } = fakeModel(["Because ", "of the rule."]);
		const h = harness(model);
		const before = JSON.stringify(h.live.messages);
		h.service.send("s1", "why plan A?");
		const state = await h.settled();
		expect(state.turns).toHaveLength(1);
		expect(state.turns[0]).toMatchObject({ question: "why plan A?", answer: "Because of the rule.", basedOn: 2, basedOnTurns: 2, model: "gw/small" });
		expect(h.events.filter((e) => e.type === "ask_delta")).toHaveLength(2);
		expect(calls[0]!.context.systemPrompt).toBe(ASK_SYSTEM_PROMPT);
		expect(Object.keys(calls[0]!.context)).toEqual(["systemPrompt", "messages"]);
		expect(JSON.stringify(h.live.messages)).toBe(before);
		const saved = JSON.parse(readFileSync(join(dir, "s1.json"), "utf8"));
		expect(saved.turns[0].answer).toBe("Because of the rule.");
	});

	it("uses the latest conversation for every question", async () => {
		const { model, calls } = fakeModel(["ok"]);
		const h = harness(model);
		h.service.send("s1", "first");
		await h.settled();
		h.live.messages = [...conversation, { role: "user", content: "new message", timestamp: 3 } as unknown as ChatMessage];
		h.service.send("s1", "second");
		const state = await h.settled();
		expect(calls[1]!.context.messages[0]!.content).toContain("new message");
		expect(state.turns[1]!.basedOn).toBe(3);
		expect(state.turns[0]!.basedOn).toBe(2);
	});

	it("refuses a second question while one is being answered, and stops on abort", async () => {
		const { model } = fakeModel(["partial"], { hang: true });
		const h = harness(model);
		h.service.send("s1", "slow");
		expect(() => h.service.send("s1", "again")).toThrow(/askBusy/);
		h.service.abort("s1");
		const state = await h.settled();
		expect(state.turns[0]).toMatchObject({ answer: "partial", error: "stopped" });
	});

	it("records a model error on the turn", async () => {
		const h = harness(fakeModel([], { fail: "quota" }).model);
		h.service.send("s1", "q");
		const state = await h.settled();
		expect(state.turns[0]!.error).toBe("quota");
	});

	it("says so when no model can be called", () => {
		const h = harness(undefined);
		expect(() => h.service.send("s1", "q")).toThrow(/askNoModel/);
		expect(h.service.state("s1").effectiveModel).toBeUndefined();
	});

	it("rejects an empty question", () => {
		expect(() => harness(fakeModel([]).model).service.send("s1", "  ")).toThrow(/messageEmpty/);
	});

	it("survives a restart: a new store reads the saved thread", async () => {
		const h = harness(fakeModel(["kept"]).model);
		h.service.send("s1", "q");
		await h.settled();
		expect(new AskStore(() => dir).get("s1").turns[0]!.answer).toBe("kept");
	});

	it("clears with undo, and the undo expires", async () => {
		const h = harness(fakeModel(["a"]).model);
		h.service.send("s1", "q");
		await h.settled();
		const { undoToken } = h.service.clear("s1");
		expect(h.service.state("s1").turns).toHaveLength(0);
		expect(h.service.restore("s1", undoToken).turns).toHaveLength(1);
		const second = h.service.clear("s1");
		await new Promise((r) => setTimeout(r, 80));
		expect(() => h.service.restore("s1", second.undoToken)).toThrow(/askUndoExpired/);
	});

	it("keeps a chosen model across clearing", () => {
		const h = harness(fakeModel([]).model);
		h.service.setModel("s1", { provider: "gw", id: "big" });
		h.service.clear("s1");
		expect(h.service.state("s1").model).toEqual({ provider: "gw", id: "big" });
	});

	it("erase deletes the file", async () => {
		const h = harness(fakeModel(["a"]).model);
		h.service.send("s1", "q");
		await h.settled();
		h.service.erase("s1");
		expect(existsSync(join(dir, "s1.json"))).toBe(false);
	});
});

describe("AskStore", () => {
	it("sets a corrupt file aside and starts empty", () => {
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, "s1.json"), "{not json");
		expect(new AskStore(() => dir).get("s1").turns).toEqual([]);
		expect(readdirSync(dir)).toContain("s1.json.bad");
	});

	it("drops a turn that was still pending when the app stopped", () => {
		writeFileSync(join(dir, "s1.json"), JSON.stringify({ version: 1, turns: [{ id: "1", question: "q", answer: "", basedOn: 0, basedOnTurns: 0, at: 1, pending: true }] }));
		expect(new AskStore(() => dir).get("s1").turns).toEqual([]);
	});

	it("never uses the session id as a path", () => {
		const store = new AskStore(() => dir);
		store.save("../evil", { turns: [] });
		expect(readdirSync(dir)).toEqual(["___evil.json"]);
	});

	it("reports a failed save and keeps the thread in memory", () => {
		const file = join(dir, "blocked");
		writeFileSync(file, "a file where the folder should be");
		const store = new AskStore(() => file);
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		expect(store.save("s1", { turns: [] })).toBe(false);
		expect(store.unsaved("s1")).toBe(true);
		expect(store.get("s1")).toEqual({ turns: [] });
		warn.mockRestore();
	});
});

/** A model that plays the given replies one call at a time; a reply with `calls` asks for those tools first. */
function scriptedModel(replies: { text?: string; calls?: { name: string; arguments: Record<string, unknown> }[] }[]) {
	const contexts: AskContext[] = [];
	const model: AskModel = {
		ref: { provider: "gw", id: "small" },
		contextWindow: 1000,
		stream(context): AskStream {
			// The service keeps appending to the same message list, so a snapshot shows what this call saw.
			contexts.push({ ...context, messages: [...context.messages] });
			const step = replies[Math.min(contexts.length - 1, replies.length - 1)]!;
			const content = [...(step.text ? [{ type: "text", text: step.text }] : []), ...(step.calls ?? []).map((c, i) => ({ type: "toolCall", id: `t${contexts.length}-${i}`, name: c.name, arguments: c.arguments }))];
			return {
				async *[Symbol.asyncIterator](): AsyncIterator<AskStreamEvent> {
					if (step.text) yield { type: "text_delta", delta: step.text };
				},
				async result() {
					return { stopReason: step.calls?.length ? "toolUse" : "stop", content };
				},
			};
		},
	};
	return { model, contexts };
}

function agentHarness(model: AskModel, extra: { subagents?: { id: string; agent: string }[]; deliver?: (to: unknown, text: string) => Promise<void> } = {}) {
	const store = new AskStore(() => dir, 50);
	const events: SessionEvent[] = [];
	const delivered: { to: unknown; text: string }[] = [];
	const subagents = extra.subagents ?? [{ id: "call1#0", agent: "scout" }];
	const service = new AskService({
		store,
		messages: () => conversation,
		model: () => model,
		emit: (_id, e) => void events.push(e),
		link: {
			progress: (_id, run) => (run ? `${run}: running` : subagents.map((s) => `${s.id} ${s.agent}: running`).join("\n")),
			subagent: (_id, run) => subagents.find((s) => s.id === run),
			askMain: async (_id, question) => `main says: ${question}`,
			askSubagent: async (_id, run, question) => `${run} says: ${question}`,
			deliver: async (_id, to, text) => {
				await (extra.deliver ?? (async () => {}))(to, text);
				delivered.push({ to, text });
			},
		},
	});
	const settled = () =>
		new Promise<AskState>((resolve) => {
			const check = () => {
				const last = [...events].reverse().find((e): e is Extract<SessionEvent, { type: "ask_update" }> => e.type === "ask_update");
				if (last && !last.ask.turns.some((t) => t.pending)) resolve(last.ask);
				else setTimeout(check, 1);
			};
			check();
		});
	return { service, store, events, delivered, settled };
}

describe("AskService as an agent", () => {
	it("offers tools and its own system prompt only when it has a link", async () => {
		const { model, contexts } = scriptedModel([{ text: "ok" }]);
		const h = agentHarness(model);
		h.service.send("s1", "q");
		await h.settled();
		expect(contexts[0]!.systemPrompt).toBe(ASK_AGENT_SYSTEM_PROMPT);
		expect(contexts[0]!.tools?.map((t) => t.name)).toEqual(["subagent_status", "ask_main", "ask_subagent", "send_to_main", "send_to_subagent"]);
	});

	it("runs a tool round, shows what it looked at, and answers after it", async () => {
		const { model, contexts } = scriptedModel([{ text: "Let me check. ", calls: [{ name: "subagent_status", arguments: {} }] }, { text: "scout is running." }]);
		const h = agentHarness(model);
		h.service.send("s1", "how is the scout doing?");
		const state = await h.settled();
		expect(state.turns[0]).toMatchObject({ answer: "Let me check. \n\nscout is running.", actions: [{ tool: "subagent_status" }] });
		const second = contexts[1]!.messages;
		expect(second.map((m) => m.role)).toEqual(["user", "assistant", "toolResult"]);
		expect(second[2]).toMatchObject({ role: "toolResult", toolName: "subagent_status", isError: false, content: [{ type: "text", text: "call1#0 scout: running" }] });
		// The streamed deltas rebuild the same text the saved answer has.
		expect(h.events.filter((e) => e.type === "ask_delta").map((e) => (e as { delta: string }).delta).join("")).toBe(state.turns[0]!.answer);
	});

	it("joins the text of several rounds with one blank line, even when a round says nothing", async () => {
		const { model } = scriptedModel([{ text: "First.", calls: [{ name: "subagent_status", arguments: {} }] }, { calls: [{ name: "subagent_status", arguments: { id: "call1#0" } }] }, { text: "Last." }]);
		const h = agentHarness(model);
		h.service.send("s1", "q");
		const state = await h.settled();
		expect(state.turns[0]!.answer).toBe("First.\n\nLast.");
		expect(state.turns[0]!.actions).toMatchObject([{ tool: "subagent_status" }, { tool: "subagent_status", detail: "call1#0" }]);
	});

	it("puts a question to the main agent or a subagent without asking the user, and tells the model it was a parallel reply", async () => {
		const { model, contexts } = scriptedModel([
			{ calls: [{ name: "ask_main", arguments: { question: "why plan A?" } }, { name: "ask_subagent", arguments: { id: "call1#0", question: "what did you find?" } }, { name: "ask_subagent", arguments: { id: "ghost", question: "?" } }, { name: "ask_main", arguments: { question: " " } }] },
			{ text: "They answered." },
		]);
		const h = agentHarness(model);
		h.service.send("s1", "ask them both");
		const state = await h.settled();
		const results = contexts[1]!.messages.filter((m) => m.role === "toolResult") as { isError: boolean; content: { text: string }[] }[];
		expect(results.map((r) => r.isError)).toEqual([false, false, true, true]);
		expect(results[0]!.content[0]!.text).toContain("main says: why plan A?");
		expect(results[0]!.content[0]!.text).toContain("not interrupted");
		expect(results[1]!.content[0]!.text).toContain("call1#0 says: what did you find?");
		expect(state.proposals).toBeUndefined();
		expect(h.delivered).toEqual([]);
		expect(state.turns[0]!.actions).toMatchObject([{ tool: "ask_main" }, { tool: "ask_subagent", detail: "call1#0" }]);
	});

	it("hands a failed parallel reply to the model as a tool error", async () => {
		const { model, contexts } = scriptedModel([{ calls: [{ name: "ask_main", arguments: { question: "q" } }] }, { text: "could not" }]);
		const store = new AskStore(() => dir, 50);
		const events: SessionEvent[] = [];
		const service = new AskService({
			store,
			messages: () => conversation,
			model: () => model,
			emit: (_id, e) => void events.push(e),
			link: { progress: () => "", subagent: () => undefined, deliver: async () => {}, askSubagent: async () => "", askMain: async () => { throw new Error("已经有几个问题在等回答，稍后再问"); } },
		});
		service.send("s1", "q");
		await new Promise<void>((resolve) => { const t = setInterval(() => { if (!store.get("s1").turns.some((x) => x.pending)) { clearInterval(t); resolve(); } }, 1); });
		const result = contexts[1]!.messages.find((m) => m.role === "toolResult") as { isError: boolean; content: { text: string }[] };
		expect(result).toMatchObject({ isError: true, content: [{ text: "已经有几个问题在等回答，稍后再问" }] });
	});

	it("turns send_to_main into a proposal that waits for the user, and delivers nothing by itself", async () => {
		const { model, contexts } = scriptedModel([{ calls: [{ name: "send_to_main", arguments: { text: "Use plan B instead." } }] }, { text: "I drafted it; it needs your approval." }]);
		const h = agentHarness(model);
		h.service.send("s1", "tell the agent to use plan B");
		const state = await h.settled();
		expect(h.delivered).toEqual([]);
		expect(state.proposals).toMatchObject([{ to: { kind: "main" }, text: "Use plan B instead.", status: "pending", turnId: state.turns[0]!.id }]);
		expect((contexts[1]!.messages[2] as { content: { text: string }[] }).content[0]!.text).toContain("not sent yet");
	});

	it("delivers an approved proposal with the user's edit, once", async () => {
		const { model } = scriptedModel([{ calls: [{ name: "send_to_subagent", arguments: { id: "call1#0", text: "Skip tests." } }] }, { text: "drafted" }]);
		const h = agentHarness(model);
		h.service.send("s1", "q");
		const first = await h.settled();
		const proposal = first.proposals![0]!;
		expect(proposal.to).toEqual({ kind: "subagent", id: "call1#0", agent: "scout" });
		const done = await h.service.decide("s1", proposal.id, "approve", "Skip the tests folder.");
		expect(h.delivered).toEqual([{ to: proposal.to, text: "Skip the tests folder." }]);
		expect(done.proposals![0]).toMatchObject({ status: "sent", text: "Skip the tests folder." });
		await expect(h.service.decide("s1", proposal.id, "approve")).rejects.toThrow(/askProposalGone/);
		expect(h.delivered).toHaveLength(1);
		expect(JSON.parse(readFileSync(join(dir, "s1.json"), "utf8")).proposals[0].status).toBe("sent");
	});

	it("rejects a proposal without delivering, and says what the agent proposed next time", async () => {
		const { model, contexts } = scriptedModel([{ calls: [{ name: "send_to_main", arguments: { text: "Stop now." } }] }, { text: "drafted" }, { text: "ok, dropped" }]);
		const h = agentHarness(model);
		h.service.send("s1", "q1");
		const state = await h.settled();
		const rejected = await h.service.decide("s1", state.proposals![0]!.id, "reject");
		expect(rejected.proposals![0]!.status).toBe("rejected");
		expect(h.delivered).toEqual([]);
		h.service.send("s1", "q2");
		await h.settled();
		const prompt = contexts.at(-1)!.messages[0]!.content as string;
		expect(prompt).toContain('[You proposed to the main agent: "Stop now." - the user rejected it]');
	});

	it("keeps a failed delivery with its reason and lets the user retry", async () => {
		let fail = true;
		const { model } = scriptedModel([{ calls: [{ name: "send_to_main", arguments: { text: "Hi." } }] }, { text: "drafted" }]);
		const h = agentHarness(model, {
			deliver: async () => {
				if (fail) throw new Error("not running");
			},
		});
		h.service.send("s1", "q");
		const state = await h.settled();
		const id = state.proposals![0]!.id;
		const failed = await h.service.decide("s1", id, "approve");
		expect(failed.proposals![0]).toMatchObject({ status: "failed", error: "not running" });
		fail = false;
		const retried = await h.service.decide("s1", id, "approve");
		expect(retried.proposals![0]!.status).toBe("sent");
		expect(retried.proposals![0]!.error).toBeUndefined();
	});

	it("refuses bad proposals as tool errors the model can read", async () => {
		const { model, contexts } = scriptedModel([
			{
				calls: [
					{ name: "send_to_main", arguments: { text: "  " } },
					{ name: "send_to_subagent", arguments: { id: "ghost", text: "hi" } },
					{ name: "send_to_main", arguments: { text: "x".repeat(ASK_PROPOSAL_MAX_CHARS + 1) } },
					{ name: "nope", arguments: {} },
				],
			},
			{ text: "could not" },
		]);
		const h = agentHarness(model);
		h.service.send("s1", "q");
		const state = await h.settled();
		expect(state.proposals).toBeUndefined();
		const results = contexts[1]!.messages.filter((m) => m.role === "toolResult") as { isError: boolean; content: { text: string }[] }[];
		expect(results.map((r) => r.isError)).toEqual([true, true, true, true]);
		expect(results[1]!.content[0]!.text).toContain("no subagent ghost");
	});

	it("does not stack the same draft twice and caps what waits for the user", async () => {
		const same = { name: "send_to_main", arguments: { text: "Same." } };
		const many = Array.from({ length: ASK_PROPOSAL_MAX_PENDING + 1 }, (_, i) => ({ name: "send_to_main", arguments: { text: `m${i}` } }));
		const { model, contexts } = scriptedModel([{ calls: [same, same, ...many] }, { text: "done" }]);
		const h = agentHarness(model);
		h.service.send("s1", "q");
		const state = await h.settled();
		expect(state.proposals).toHaveLength(ASK_PROPOSAL_MAX_PENDING);
		const results = contexts[1]!.messages.filter((m) => m.role === "toolResult") as { isError: boolean; content: { text: string }[] }[];
		expect(results[1]!.content[0]!.text).toContain("already waiting");
		expect(results.at(-1)!.isError).toBe(true);
	});

	it("stops after the round limit instead of looping on tools", async () => {
		const { model, contexts } = scriptedModel([{ text: "again", calls: [{ name: "subagent_status", arguments: {} }] }]);
		const h = agentHarness(model);
		h.service.send("s1", "q");
		const state = await h.settled();
		expect(contexts).toHaveLength(6);
		expect(state.turns[0]!.pending).toBe(false);
	});

	it("keeps proposals across a restart and drops those of an unfinished question", async () => {
		const { model } = scriptedModel([{ calls: [{ name: "send_to_main", arguments: { text: "Keep me." } }] }, { text: "drafted" }]);
		const h = agentHarness(model);
		h.service.send("s1", "q");
		const state = await h.settled();
		const again = new AskStore(() => dir).get("s1");
		expect(again.proposals).toMatchObject([{ id: state.proposals![0]!.id, status: "pending" }]);
		const file = JSON.parse(readFileSync(join(dir, "s1.json"), "utf8"));
		file.proposals.push({ ...file.proposals[0], id: "orphan", turnId: "gone" });
		writeFileSync(join(dir, "s1.json"), JSON.stringify(file));
		expect(new AskStore(() => dir).get("s1").proposals).toHaveLength(1);
	});

	it("throws when the proposal does not exist", async () => {
		const h = agentHarness(scriptedModel([{ text: "x" }]).model);
		await expect(h.service.decide("s1", "nope", "approve")).rejects.toThrow(/askProposalGone/);
	});
});

describe("AskService.relay", () => {
	it("turns one answer into a pending proposal for the main agent, from a model call without tools", async () => {
		const { model, contexts } = scriptedModel([{ text: "The answer, long." }, { text: "Use plan B." }]);
		const h = agentHarness(model);
		h.service.send("s1", "what should change?");
		const first = await h.settled();
		const state = await h.service.relay("s1", first.turns[0]!.id);
		expect(state.proposals).toMatchObject([{ to: { kind: "main" }, text: "Use plan B.", status: "pending", turnId: first.turns[0]!.id }]);
		expect(contexts[1]!.tools).toBeUndefined();
		expect(h.delivered).toEqual([]);
		await expect(h.service.relay("s1", "nope")).rejects.toThrow(/askProposalGone/);
	});
});
