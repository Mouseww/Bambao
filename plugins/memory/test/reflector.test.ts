// The background learner: what it reads, when it runs, and what it will not do.
import type { SessionSignal } from "@bambao/plugin-sdk";
import type { ChatMessage } from "@bambao/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addUserLine, emptyProfile } from "../src/profile.ts";
import { defaultSettings, type ProfileState } from "../src/profile-plugin.ts";
import { buildPrompt, parsePatch, startReflector, transcriptOf, IDLE_MS, SIGNAL_DEBOUNCE_MS } from "../src/reflector.ts";

const user = (text: string): ChatMessage => ({ role: "user", content: text, timestamp: 1 }) as ChatMessage;
const bot = (text: string): ChatMessage => ({ role: "assistant", content: [{ type: "text", text }], provider: "p", model: "m", usage: {}, stopReason: "stop", timestamp: 2 }) as unknown as ChatMessage;

function rig(opts: { messages?: ChatMessage[]; reply?: string | Error; settings?: Partial<ReturnType<typeof defaultSettings>> } = {}) {
	let state: ProfileState = { profile: emptyProfile("2026-01-01T00:00:00.000Z"), blocked: { texts: [], removeIds: [] }, runs: [], settings: { ...defaultSettings(), consent: "granted", consentModel: "bambao-default", ...opts.settings } };
	const settledFns: ((i: { sessionId: string; runtime: "pi"; aborted: boolean }) => void)[] = [];
	const signalFns: ((s: SessionSignal) => void)[] = [];
	const messages = opts.messages ?? [user("我是后端工程师，用 Windows"), bot("好的")];
	const complete = vi.fn(async () => {
		if (opts.reply instanceof Error) throw opts.reply;
		return opts.reply ?? '{"add":[{"section":"identity","text":"后端工程师","evidence":"我是后端工程师"}]}';
	});
	const notify = vi.fn();
	const ctx = {
		log: { info() {}, warn() {}, error() {} },
		complete,
		sessions: {
			onSettled: (fn: (typeof settledFns)[number]) => void settledFns.push(fn),
			onSignal: (fn: (s: SessionSignal) => void) => void signalFns.push(fn),
			messages: async (_id: string, o?: { afterIndex?: number }) => messages.slice(o?.afterIndex ?? 0),
		},
	};
	const reflector = startReflector(ctx as never, { read: async () => state, write: async (fn) => (state = fn(state)), notify });
	return { reflector, complete, notify, get: () => state, settle: () => settledFns.forEach((f) => f({ sessionId: "s1", runtime: "pi", aborted: false })), signal: (kind: SessionSignal["kind"], text?: string) => signalFns.forEach((f) => f({ sessionId: "s1", runtime: "pi", kind, at: 0, ...(text ? { text } : {}) })) };
}

describe("reading the reply", () => {
	it("takes a good patch, even inside a code fence", () => {
		const p = parsePatch('```json\n{"add":[{"section":"style","text":"先给结论"}],"seen":["a"]}\n```');
		expect(p?.add).toEqual([{ section: "style", text: "先给结论" }]);
		expect(p?.seen).toEqual(["a"]);
	});
	it("skips items of the wrong shape and refuses non-JSON", () => {
		expect(parsePatch('{"add":[{"section":"nope","text":"x"},{"section":"focus"},5],"remove":[{"id":3}]}')).toMatchObject({ add: [], remove: [] });
		expect(parsePatch("sorry, no")).toBeUndefined();
		expect(parsePatch("[1]")).toBeUndefined();
	});
	it("cuts evidence short", () => {
		const p = parsePatch(JSON.stringify({ add: [{ section: "focus", text: "x", evidence: "e".repeat(500) }] }));
		expect(p?.add?.[0]?.evidence?.length).toBeLessThan(90);
	});
});

describe("what the model is shown", () => {
	it("only the words of the person and the assistant, counting the person's messages", () => {
		const tool = { role: "toolResult", toolCallId: "t", toolName: "x", content: [{ type: "text", text: "SECRET FILE" }], isError: false, timestamp: 3 } as ChatMessage;
		const t = transcriptOf([user("hi"), tool, bot("hello")]);
		expect(t.userCount).toBe(1);
		expect(t.text).toContain("PERSON: hi");
		expect(t.text).not.toContain("SECRET FILE");
	});
	it("pinned lines are marked and interruptions are listed as moments", () => {
		const added = addUserLine(emptyProfile("t"), "style", "先结论", { source: "user", pinned: true, now: "t" });
		const prompt = buildPrompt(added.profile, "PERSON: x", [{ sessionId: "s", runtime: "pi", kind: "rework", at: 0 }]);
		expect(prompt).toContain("pinned");
		expect(prompt).toContain("asked for the last answer to be redone");
	});
});

describe("when it runs", () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());

	it("after ten quiet minutes, and records what it changed", async () => {
		const r = rig();
		r.settle();
		await vi.advanceTimersByTimeAsync(IDLE_MS - 1000);
		expect(r.complete).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(2000);
		expect(r.complete).toHaveBeenCalledTimes(1);
		expect(r.get().profile.sections.identity[0]).toMatchObject({ text: "后端工程师", source: "reflector" });
		expect(r.get().runs[0]).toMatchObject({ trigger: "idle", readMessages: 2 });
		expect(r.notify).toHaveBeenCalled();
	});

	it("after a signal, once the debounce is over", async () => {
		const r = rig();
		r.signal("rework");
		r.signal("steer", "别用表格");
		await vi.advanceTimersByTimeAsync(SIGNAL_DEBOUNCE_MS + 10);
		expect(r.complete).toHaveBeenCalledTimes(1);
		expect(JSON.stringify(r.complete.mock.calls[0])).toContain("别用表格");
	});

	it("every eight messages from the person without waiting", async () => {
		const many = Array.from({ length: 8 }, (_, i) => user(`m${i}`));
		const r = rig({ messages: many });
		r.settle();
		await vi.advanceTimersByTimeAsync(10);
		expect(r.complete).toHaveBeenCalledTimes(1);
		expect(r.get().runs[0]?.trigger).toBe("batch");
	});

	it("never reads anything before the person agreed, or when learning is off, or for another model", async () => {
		for (const settings of [{ consent: null }, { consent: "declined" as const }, { learn: false }, { consentModel: "other/model" }]) {
			const r = rig({ settings });
			await r.reflector.run("s1", "idle");
			expect(r.complete).not.toHaveBeenCalled();
		}
	});

	it("passes on the chosen model and does not substitute another when the call fails", async () => {
		const r = rig({ settings: { model: { provider: "anthropic", id: "haiku" }, consentModel: "anthropic/haiku" }, reply: new Error("not logged in") });
		await r.reflector.run("s1", "idle");
		expect(r.complete).toHaveBeenCalledTimes(1);
		expect((r.complete.mock.calls[0] as unknown as [{ model: unknown }])[0].model).toEqual({ provider: "anthropic", id: "haiku" });
		expect(r.get().runs).toEqual([]);
	});

	it("does not read the same messages twice", async () => {
		const r = rig();
		await r.reflector.run("s1", "idle");
		await r.reflector.run("s1", "idle");
		expect(r.complete).toHaveBeenCalledTimes(1);
	});

	it("keeps a pass that only dropped things in the history, and leaves a nothing-to-say reply out of it", async () => {
		const secret = rig({ reply: '{"add":[{"section":"focus","text":"token: abcdefghijkl1234"}]}' });
		await secret.reflector.run("s1", "idle");
		expect(secret.get().runs[0]?.dropped[0]?.reason).toBe("secret");
		expect(secret.get().profile.sections.focus).toEqual([]);
		const none = rig({ reply: "{}" });
		await none.reflector.run("s1", "idle");
		expect(none.get().runs).toEqual([]);
	});
});
