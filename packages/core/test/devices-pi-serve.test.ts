import { type Api, type AssistantMessage, type AssistantMessageEventStream, createAssistantMessageEventStream, type Model, type SimpleStreamOptions } from "@earendil-works/pi-ai";
import { model, reply, textStream } from "./devices-pi-fakes.ts";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HubEvent, InboundSession } from "../src/devices/device-hub.ts";
import type { PeerCallContext, PeerMethod } from "../src/devices/peer-rpc.ts";
import { type PiServeSource, registerPiServe, toWireEvent } from "../src/devices/pi-serve.ts";

class FakeHub {
	readonly methods = new Map<string, PeerMethod>();
	readonly serving = new Map<number, InboundSession>();
	private seq = 0;
	private readonly listeners = new Set<(e: HubEvent) => void>();
	subscribe(l: (e: HubEvent) => void): () => void {
		this.listeners.add(l);
		return () => void this.listeners.delete(l);
	}
	emit(e: HubEvent): void {
		for (const l of this.listeners) l(e);
	}
	register(method: string, def: PeerMethod): () => void {
		this.methods.set(method, def);
		return () => this.methods.delete(method);
	}
	serve(entry: InboundSession): () => void {
		const id = ++this.seq;
		this.serving.set(id, entry);
		return () => void this.serving.delete(id);
	}
	call(method: string, params: unknown, peerId = "sid-a", signal = new AbortController().signal) {
		const events: unknown[] = [];
		const ctx: PeerCallContext = { peerId, signal, emit: (d) => events.push(d) };
		const def = this.methods.get(method);
		if (!def) throw new Error(`no ${method}`);
		return { events, result: Promise.resolve().then(() => def.handler(params, ctx)) };
	}
}

function source(over: Partial<PiServeSource> = {}): PiServeSource & { calls: { model: Model<Api>; options: SimpleStreamOptions; messages: unknown }[] } {
	const calls: { model: Model<Api>; options: SimpleStreamOptions; messages: unknown }[] = [];
	const models = [model("gw", "m1"), model("anthropic", "claude", { reasoning: false }), model("hidden", "h1"), model("device:sid-c", "x/y")];
	return {
		calls,
		version: () => "1.7.0",
		available: async () => models,
		hidden: () => ["hidden/h1"],
		isSubscription: (p) => p === "anthropic",
		thinkingLevels: (m) => (m.reasoning ? ["off", "low", "high"] : ["off"]),
		getModel: (p, id) => models.find((m) => m.provider === p && m.id === id),
		streamSimple: (m, ctx, options) => {
			calls.push({ model: m, options, messages: ctx.messages });
			return textStream("hi");
		},
		...over,
	};
}

const params = (over: Record<string, unknown> = {}) => ({ provider: "gw", id: "m1", messages: [{ role: "user", content: "hello", timestamp: 1 }], options: {}, ...over });

afterEach(() => {
	vi.useRealTimers();
});

describe("pi.models", () => {
	it("lists available models minus hidden ones and other devices', with the credential kind", async () => {
		const hub = new FakeHub();
		registerPiServe(hub, source());
		const r = (await hub.call("pi.models", {}).result) as { piVersion: string; models: Record<string, unknown>[] };
		expect(r.piVersion).toBe("1.7.0");
		expect(r.models.map((m) => `${m.provider}/${m.id}`)).toEqual(["gw/m1", "anthropic/claude"]);
		expect(r.models[0]).toEqual({ provider: "gw", id: "m1", name: "m1 name", reasoning: true, input: ["text", "image"], contextWindow: 1000, maxTokens: 100, cost: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 0.2 }, thinkingLevels: ["off", "low", "high"], credential: "apiKey" });
		expect(r.models[1]).toMatchObject({ credential: "subscription", thinkingLevels: ["off"] });
	});
});

describe("pi.stream", () => {
	it("streams events without partial (start keeps it, *_start carries the block) and answers the final message", async () => {
		const hub = new FakeHub();
		const src = source();
		registerPiServe(hub, src);
		const { events, result } = hub.call("pi.stream", params());
		const final = (await result) as AssistantMessage;
		expect(final).toMatchObject({ stopReason: "stop", content: [{ type: "text", text: "hi" }] });
		const types = (events as { type: string }[]).map((e) => e.type);
		expect(types).toEqual(["start", "text_start", "text_delta", "text_end", "done"]);
		expect(events[0]).toHaveProperty("partial");
		for (const e of events.slice(1)) expect(e).not.toHaveProperty("partial");
		expect(events[1]).toEqual({ type: "text_start", contentIndex: 0, block: { type: "text", text: "" } });
		expect(src.calls[0]?.messages).toEqual(params().messages);
	});

	it("passes only whitelisted options to the model", async () => {
		const hub = new FakeHub();
		const src = source();
		registerPiServe(hub, src);
		const options = { reasoning: "high", maxTokens: 50, temperature: 0.5, sessionId: "s1", toolChoice: "auto", apiKey: "stolen", headers: { x: "1" }, fetch: "f", env: { A: "1" }, onPayload: "p", metadata: { user_id: "u" } };
		await hub.call("pi.stream", params({ options })).result;
		const got = src.calls[0]?.options as Record<string, unknown>;
		expect(got).toMatchObject({ reasoning: "high", maxTokens: 50, temperature: 0.5, sessionId: "s1", toolChoice: "auto" });
		for (const k of ["apiKey", "headers", "fetch", "env", "onPayload", "metadata"]) expect(got).not.toHaveProperty(k);
		expect(got.signal).toBeInstanceOf(AbortSignal);
	});

	it("refuses unknown models and device models", async () => {
		const hub = new FakeHub();
		registerPiServe(hub, source());
		await expect(hub.call("pi.stream", params({ provider: "gw", id: "nope" })).result).rejects.toMatchObject({ code: "model_not_found" });
		await expect(hub.call("pi.stream", params({ provider: "device:sid-c", id: "x/y" })).result).rejects.toMatchObject({ code: "model_not_found" });
	});

	it("turns a thrown error into an error event and an error message, not a failed request", async () => {
		const hub = new FakeHub();
		registerPiServe(
			hub,
			source({
				streamSimple: () => {
					throw new Error("no key");
				},
			}),
		);
		const { events, result } = hub.call("pi.stream", params());
		const final = (await result) as AssistantMessage;
		expect(final).toMatchObject({ stopReason: "error", errorMessage: "no key", provider: "gw", model: "m1" });
		expect(events).toEqual([{ type: "error", reason: "error", error: final }]);
	});

	it("answers busy past 8 streams from one device", async () => {
		const hub = new FakeHub();
		const pending: AssistantMessageEventStream[] = [];
		registerPiServe(
			hub,
			source({
				streamSimple: () => {
					const s = createAssistantMessageEventStream();
					pending.push(s);
					return s;
				},
			}),
		);
		const running = Array.from({ length: 8 }, () => hub.call("pi.stream", params()));
		await new Promise((r) => setTimeout(r, 0));
		await expect(hub.call("pi.stream", params()).result).rejects.toMatchObject({ code: "busy" });
		// Another device has its own allowance.
		const other = hub.call("pi.stream", params(), "sid-other");
		await new Promise((r) => setTimeout(r, 0));
		expect(pending).toHaveLength(9);
		for (const s of pending) {
			s.push({ type: "done", reason: "stop", message: reply("ok") });
			s.end();
		}
		await Promise.all([...running.map((r) => r.result), other.result]);
	});

	it("sends a keepalive every interval while the stream runs", async () => {
		vi.useFakeTimers();
		const hub = new FakeHub();
		let s: AssistantMessageEventStream | undefined;
		registerPiServe(
			hub,
			source({
				streamSimple: () => {
					s = createAssistantMessageEventStream();
					return s;
				},
			}),
		);
		const { events, result } = hub.call("pi.stream", params());
		await vi.advanceTimersByTimeAsync(25_000);
		expect(events.filter((e) => (e as { type: string }).type === "keepalive")).toHaveLength(2);
		s?.push({ type: "done", reason: "stop", message: reply("ok") });
		s?.end();
		await result;
		await vi.advanceTimersByTimeAsync(30_000);
		expect(events.filter((e) => (e as { type: string }).type === "keepalive")).toHaveLength(2);
	});

	it("passes the caller's cancel to the model request", async () => {
		const hub = new FakeHub();
		let seen: AbortSignal | undefined;
		registerPiServe(
			hub,
			source({
				streamSimple: (_m, _c, options) => {
					seen = options.signal;
					const s = createAssistantMessageEventStream();
					options.signal?.addEventListener("abort", () => {
						s.push({ type: "error", reason: "aborted", error: reply("", { stopReason: "aborted" }) });
						s.end();
					});
					return s;
				},
			}),
		);
		const cancel = new AbortController();
		const { result } = hub.call("pi.stream", params(), "sid-a", cancel.signal);
		await new Promise((r) => setTimeout(r, 0));
		cancel.abort();
		expect(seen?.aborted).toBe(true);
		await expect(result).resolves.toMatchObject({ stopReason: "aborted" });
	});

	it("registers the work as serving: one entry per session id, models used, kept a while after the last stream", async () => {
		vi.useFakeTimers();
		const hub = new FakeHub();
		registerPiServe(hub, source(), { lingerMs: 1000 });
		await hub.call("pi.stream", params({ options: { sessionId: "s1" } })).result;
		await hub.call("pi.stream", params({ options: { sessionId: "s1" }, provider: "anthropic", id: "claude" })).result;
		await hub.call("pi.stream", params({ options: { sessionId: "s2" } })).result;
		await hub.call("pi.stream", params()).result;
		const entries = [...hub.serving.values()];
		expect(entries).toHaveLength(3);
		expect(entries.every((e) => e.deviceId === "sid-a")).toBe(true);
		expect(entries.map((e) => e.models).sort()).toEqual([["m1 name"], ["m1 name"], ["m1 name", "claude name"]].sort());
		await vi.advanceTimersByTimeAsync(999);
		expect(hub.serving.size).toBe(3);
		await vi.advanceTimersByTimeAsync(2);
		expect(hub.serving.size).toBe(0);
	});

	it("ending the serving entry (disconnect) forgets the device's entries", async () => {
		const hub = new FakeHub();
		registerPiServe(hub, source());
		await hub.call("pi.stream", params({ options: { sessionId: "s1" } })).result;
		const [entry] = [...hub.serving.values()];
		entry?.end();
		expect(hub.serving.size).toBe(0);
	});
});

describe("pi.stream hardening", () => {
	it("H1: sanitizes the peer's options: known sampling keys only, no metadata, clamped numbers, literal values", async () => {
		const hub = new FakeHub();
		const src = source();
		registerPiServe(hub, src);
		const options = JSON.parse(
			JSON.stringify({
				samplingParams: { temperature: 0.2, top_p: 0.9, top_k: "5", min_p: 0.1, seed: 7, model: "evil", messages: [], stream: false, tools: [] },
				metadata: { user_id: "u" },
				thinkingBudgets: { low: 100, medium: 1.5, high: -1, huge: 5 },
				maxTokens: 1e9,
				timeoutMs: 1e9,
				maxRetries: 99,
				temperature: 7,
				transport: "evil",
				toolChoice: { type: "function" },
				cacheRetention: "long",
				reasoning: "ultra",
				sessionId: "x".repeat(201),
			}),
		) as Record<string, unknown>;
		// Own __proto__ / constructor keys, as JSON.parse makes them.
		(options.samplingParams as Record<string, unknown>) = JSON.parse('{"__proto__":{"polluted":1},"constructor":{"x":1},"top_p":0.5}');
		(options.thinkingBudgets as Record<string, unknown>) = JSON.parse('{"__proto__":{"polluted":1},"low":100,"medium":1.5,"high":-1,"huge":5}');
		await hub.call("pi.stream", params({ options })).result;
		const got = src.calls[0]?.options as Record<string, unknown>;
		expect(got.samplingParams).toEqual({ top_p: 0.5 });
		expect(Object.getPrototypeOf(got.samplingParams)).toBe(Object.prototype);
		expect(got.thinkingBudgets).toEqual({ low: 100 });
		expect(({} as Record<string, unknown>).polluted).toBeUndefined();
		expect(got).not.toHaveProperty("metadata");
		expect(got).toMatchObject({ maxTokens: 100, timeoutMs: 600_000, maxRetries: 5, temperature: 2, cacheRetention: "long" });
		for (const k of ["transport", "toolChoice", "reasoning", "sessionId"]) expect(got).not.toHaveProperty(k);
	});

	it("H1: keeps valid options as they are and drops bad numbers", async () => {
		const hub = new FakeHub();
		const src = source();
		registerPiServe(hub, src);
		const options = { samplingParams: { temperature: 0.3, top_p: 0.9, top_k: 40, min_p: 0.05, repetition_penalty: 1.1, presence_penalty: 0, frequency_penalty: 0.2, seed: 1 }, maxTokens: 50, maxRetries: 0, timeoutMs: 1000, transport: "sse", toolChoice: "none", reasoning: "high", sessionId: "s1", thinkingBudgets: { minimal: 1, low: 2, medium: 3, high: 4 } };
		await hub.call("pi.stream", params({ options })).result;
		expect(src.calls[0]?.options).toMatchObject(options);
		await hub.call("pi.stream", params({ options: { maxTokens: -3, temperature: "hot", maxRetries: 1.5, timeoutMs: 0 } })).result;
		const got = src.calls[1]?.options as Record<string, unknown>;
		for (const k of ["maxTokens", "temperature", "maxRetries", "timeoutMs"]) expect(got).not.toHaveProperty(k);
	});

	it("H2: refuses hidden models and models without configured auth (not in available)", async () => {
		const hub = new FakeHub();
		const noAuth = model("noauth", "n1");
		const src = source();
		registerPiServe(hub, { ...src, getModel: (p, id) => (p === "noauth" && id === "n1" ? noAuth : src.getModel(p, id)) });
		await expect(hub.call("pi.stream", params({ provider: "hidden", id: "h1" })).result).rejects.toMatchObject({ code: "model_not_found" });
		await expect(hub.call("pi.stream", params({ provider: "noauth", id: "n1" })).result).rejects.toMatchObject({ code: "model_not_found" });
		expect(src.calls).toHaveLength(0);
	});

	it("M1: redacts upstream error text and drops diagnostics, in events, result and logs", async () => {
		const hub = new FakeHub();
		const secret = "401 from https://api.example.com/v1/chat?key=abc123: Bearer sk-abcdefghijklmnop1234 invalid; api_key=hunter2hunter2 token aGVsbG8gd29ybGQgdGhpcyBpcyBhIGxvbmcgc2VjcmV0IHN0cmluZw";
		registerPiServe(
			hub,
			source({
				streamSimple: () => {
					const s = createAssistantMessageEventStream();
					queueMicrotask(() => {
						const error = { ...reply("", { stopReason: "error", errorMessage: secret }), diagnostics: [{ kind: "x", detail: secret }], rawStopReason: secret } as unknown as AssistantMessage;
						s.push({ type: "error", reason: "error", error });
						s.end();
					});
					return s;
				},
			}),
		);
		const { events, result } = hub.call("pi.stream", params());
		const final = (await result) as AssistantMessage & Record<string, unknown>;
		const wire = JSON.stringify(events) + JSON.stringify(final);
		for (const leak of ["https://", "api.example.com", "sk-abcdefghijklmnop1234", "hunter2hunter2", "aGVsbG8gd29ybGQgdGhpcyBpcyBhIGxvbmcgc2VjcmV0IHN0cmluZw"]) expect(wire).not.toContain(leak);
		expect(final.errorMessage).toContain("401 from");
		expect(final).not.toHaveProperty("diagnostics");
		expect(final).not.toHaveProperty("rawStopReason");

		const logs: string[] = [];
		const hub2 = new FakeHub();
		registerPiServe(
			hub2,
			source({
				streamSimple: () => {
					throw new Error(secret);
				},
			}),
			{ log: (m) => void logs.push(m) },
		);
		const r2 = (await hub2.call("pi.stream", params()).result) as AssistantMessage;
		for (const leak of ["https://", "sk-abcdefghijklmnop1234", "hunter2hunter2"]) {
			expect(r2.errorMessage).not.toContain(leak);
			expect(logs.join("\n")).not.toContain(leak);
		}
	});

	it("M2: aborts the model request when the upstream sends nothing for 5 minutes; keepalives do not count", async () => {
		vi.useFakeTimers();
		const hub = new FakeHub();
		let seen: AbortSignal | undefined;
		registerPiServe(
			hub,
			source({
				streamSimple: (_m, _c, options) => {
					seen = options.signal;
					return createAssistantMessageEventStream();
				},
			}),
		);
		const { events, result } = hub.call("pi.stream", params());
		await vi.advanceTimersByTimeAsync(5 * 60_000 - 1000);
		expect(seen?.aborted).toBe(false);
		await vi.advanceTimersByTimeAsync(2000);
		expect(seen?.aborted).toBe(true);
		await expect(result).resolves.toMatchObject({ stopReason: "error" });
		const keepalives = events.filter((e) => (e as { type: string }).type === "keepalive").length;
		await vi.advanceTimersByTimeAsync(60_000);
		expect(events.filter((e) => (e as { type: string }).type === "keepalive").length).toBe(keepalives);
	});

	it("M2: a cancel ends the call even when the provider ignores the signal, freeing the slot", async () => {
		vi.useFakeTimers();
		const hub = new FakeHub();
		registerPiServe(hub, source({ streamSimple: () => createAssistantMessageEventStream() }), { maxStreams: 1 });
		const cancel = new AbortController();
		const { events, result } = hub.call("pi.stream", params(), "sid-a", cancel.signal);
		await vi.advanceTimersByTimeAsync(0);
		cancel.abort();
		await expect(result).resolves.toMatchObject({ stopReason: "aborted" });
		const n = events.length;
		await vi.advanceTimersByTimeAsync(30_000);
		expect(events.length).toBe(n);
		// The running slot was given back: another stream is not busy.
		const next = hub.call("pi.stream", params());
		await vi.advanceTimersByTimeAsync(0);
		expect(await Promise.race([next.result.then(() => "settled", (e: { code?: string }) => e.code), Promise.resolve("running")])).toBe("running");
	});

	it("L1: the open switch turning off aborts running streams from every device", async () => {
		const hub = new FakeHub();
		const seen: AbortSignal[] = [];
		registerPiServe(
			hub,
			source({
				streamSimple: (_m, _c, options) => {
					if (options.signal) seen.push(options.signal);
					return createAssistantMessageEventStream();
				},
			}),
		);
		const a = hub.call("pi.stream", params(), "sid-a");
		const c = hub.call("pi.stream", params(), "sid-c");
		await new Promise((r) => setTimeout(r, 0));
		hub.emit({ type: "closed" });
		await expect(a.result).rejects.toMatchObject({ code: "not_open" });
		await expect(c.result).rejects.toMatchObject({ code: "not_open" });
		expect(seen.map((s) => s.aborted)).toEqual([true, true]);
	});
});

describe("toWireEvent", () => {
	it("keeps done and error as they are when they carry only what A needs", () => {
		const e = { type: "done" as const, reason: "stop" as const, message: reply("x") };
		expect(toWireEvent(e)).toEqual(e);
	});
});
