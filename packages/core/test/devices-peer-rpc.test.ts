import { afterEach, describe, expect, it, vi } from "vitest";
import { PART_THRESHOLD, type PeerMethod, PeerRpc } from "../src/devices/peer-rpc.ts";

afterEach(() => {
	vi.useRealTimers();
});

/** Two ends wired back to back; `sent` records every frame each side wrote. */
function wire(methods: Record<string, PeerMethod> = {}, opts: { open?: boolean; timeoutMs?: number; deliver?: boolean } = {}) {
	const sentByA: string[] = [];
	const sentByB: string[] = [];
	let open = opts.open ?? true;
	const map = new Map(Object.entries(methods));
	let deliver = opts.deliver ?? true;
	const a: PeerRpc = new PeerRpc({ peerId: "B", send: (t) => (sentByA.push(t), deliver && queueMicrotask(() => b.receive(t))), methods: () => new Map(), isOpen: () => true, ...(opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : {}) });
	const b: PeerRpc = new PeerRpc({ peerId: "A", send: (t) => (sentByB.push(t), deliver && queueMicrotask(() => a.receive(t))), methods: () => map, isOpen: () => open });
	return { a, b, sentByA, sentByB, setOpen: (v: boolean) => void (open = v), setDeliver: (v: boolean) => void (deliver = v) };
}

describe("PeerRpc", () => {
	it("answers a request", async () => {
		const { a } = wire({ ping: { always: true, handler: () => ({ at: 5 }) } });
		await expect(a.request("ping", {})).resolves.toEqual({ at: 5 });
	});

	it("passes params and the caller's device id", async () => {
		const { a } = wire({ echo: { handler: (p, ctx) => ({ p, from: ctx.peerId }) } });
		await expect(a.request("echo", { x: 1 })).resolves.toEqual({ p: { x: 1 }, from: "A" });
	});

	it("turns a thrown error into a coded error", async () => {
		const { a } = wire({
			boom: {
				handler: () => {
					throw Object.assign(new Error("nope"), { code: "bad_thing" });
				},
			},
		});
		await expect(a.request("boom", {})).rejects.toMatchObject({ code: "bad_thing", message: "nope" });
		await expect(a.request("missing", {})).rejects.toMatchObject({ code: "unknown_method" });
	});

	it("refuses everything but ping while not open", async () => {
		const { a, setOpen } = wire({ ping: { always: true, handler: () => ({ at: 1 }) }, work: { handler: () => "done" } });
		setOpen(false);
		await expect(a.request("ping", {})).resolves.toEqual({ at: 1 });
		await expect(a.request("work", {})).rejects.toMatchObject({ code: "not_open" });
		setOpen(true);
		await expect(a.request("work", {})).resolves.toBe("done");
	});

	it("streams events before the answer", async () => {
		const { a } = wire({
			stream: {
				handler: (_p, ctx) => {
					ctx.emit(1);
					ctx.emit(2);
					return "end";
				},
			},
		});
		const seen: unknown[] = [];
		await expect(a.request("stream", {}, { onEvent: (d) => seen.push(d) })).resolves.toBe("end");
		expect(seen).toEqual([1, 2]);
	});

	it("times out after the default 30 seconds and tells the other side to stop", async () => {
		vi.useFakeTimers();
		let aborted = false;
		const { a, sentByA } = wire({
			slow: {
				handler: (_p, ctx) =>
					new Promise((resolve) => {
						ctx.signal.addEventListener("abort", () => {
							aborted = true;
							resolve(null);
						});
					}),
			},
		});
		const p = a.request("slow", {});
		const failed = expect(p).rejects.toMatchObject({ code: "timeout" });
		await vi.advanceTimersByTimeAsync(29_999);
		expect(aborted).toBe(false);
		await vi.advanceTimersByTimeAsync(2);
		await failed;
		expect(JSON.parse(sentByA.at(-1)!)).toMatchObject({ type: "cancel" });
		expect(aborted).toBe(true);
	});

	it("cancels: the caller's signal aborts the handler and no answer is sent", async () => {
		let started!: () => void;
		const running = new Promise<void>((r) => (started = r));
		let aborted = false;
		const { a, sentByB } = wire({
			slow: {
				handler: (_p, ctx) =>
					new Promise((resolve) => {
						started();
						ctx.signal.addEventListener("abort", () => {
							aborted = true;
							resolve("late");
						});
					}),
			},
		});
		const ac = new AbortController();
		const p = a.request("slow", {}, { signal: ac.signal });
		await running;
		ac.abort();
		await expect(p).rejects.toMatchObject({ code: "cancelled" });
		await new Promise((r) => setTimeout(r, 5));
		expect(aborted).toBe(true);
		expect(sentByB.filter((t) => JSON.parse(t).type === "res")).toEqual([]);
	});

	it("splits a large message into parts and puts it back together", async () => {
		const big = "x".repeat(PART_THRESHOLD * 2) + "é✓";
		const { a, sentByA, sentByB } = wire({ echo: { handler: (p) => p } });
		await expect(a.request("echo", { big })).resolves.toEqual({ big });
		const partsA = sentByA.map((t) => JSON.parse(t)).filter((f) => f.type === "part");
		expect(partsA.length).toBeGreaterThan(1);
		expect(partsA.at(-1).last).toBe(true);
		expect(partsA.slice(0, -1).every((f) => f.last === false)).toBe(true);
		expect(partsA.map((f) => f.seq)).toEqual(partsA.map((_f, i) => i));
		for (const t of [...sentByA, ...sentByB]) expect(Buffer.byteLength(t)).toBeLessThanOrEqual(PART_THRESHOLD + 1024);
	});

	it("drops a message whose parts arrive out of order", async () => {
		const got: string[] = [];
		const b = new PeerRpc({ peerId: "A", send: (t) => got.push(t), methods: () => new Map([["echo", { handler: (p: unknown) => p }]]), isOpen: () => true });
		const text = JSON.stringify({ id: "r1", type: "req", method: "echo", params: { v: 1 } });
		b.receive(JSON.stringify({ id: "r1", type: "part", seq: 1, last: true, chunk: text.slice(5) }));
		b.receive(JSON.stringify({ id: "r1", type: "part", seq: 0, last: false, chunk: text.slice(0, 5) }));
		await new Promise((r) => setTimeout(r, 5));
		expect(got).toEqual([]);
	});

	it("fails every waiting request with device_offline when the peer goes away", async () => {
		const { a, setDeliver } = wire({ ping: { always: true, handler: () => ({ at: 1 }) } });
		setDeliver(false);
		const p1 = a.request("ping", {});
		const p2 = a.request("ping", {});
		a.close();
		await expect(p1).rejects.toMatchObject({ code: "device_offline" });
		await expect(p2).rejects.toMatchObject({ code: "device_offline" });
		await expect(a.request("ping", {})).rejects.toMatchObject({ code: "device_offline" });
	});

	it("stops calls it is serving when closed", async () => {
		let started!: () => void;
		const running = new Promise<void>((r) => (started = r));
		let aborted = false;
		const { a, b } = wire({
			slow: {
				handler: (_p, ctx) =>
					new Promise(() => {
						started();
						ctx.signal.addEventListener("abort", () => void (aborted = true));
					}),
			},
		});
		void a.request("slow", {}).catch(() => {});
		await running;
		b.close();
		expect(aborted).toBe(true);
		a.close();
	});

	it("a throwing onEvent does not escape receive and the answer still arrives", async () => {
		const { a } = wire({
			stream: {
				handler: (_p, ctx) => {
					ctx.emit(1);
					return "end";
				},
			},
		});
		const p = a.request("stream", {}, {
			onEvent: () => {
				throw new Error("listener broke");
			},
		});
		expect(() => a.receive(JSON.stringify({ id: "r1", type: "event", data: 0 }))).not.toThrow();
		await expect(p).resolves.toBe("end");
	});

	it("reports a request timeout through onTimeout", async () => {
		vi.useFakeTimers();
		let timeouts = 0;
		const a = new PeerRpc({ peerId: "B", send: () => {}, methods: () => new Map(), isOpen: () => true, timeoutMs: 100, onTimeout: () => void timeouts++ });
		const failed = expect(a.request("x", {})).rejects.toMatchObject({ code: "timeout" });
		await vi.advanceTimersByTimeAsync(101);
		await failed;
		expect(timeouts).toBe(1);
	});

	it("a request without a deadline waits past the timeout and still cancels through its signal", async () => {
		vi.useFakeTimers();
		const sent: string[] = [];
		const a = new PeerRpc({ peerId: "B", send: (t) => void sent.push(t), methods: () => new Map(), isOpen: () => true, timeoutMs: 100, onTimeout: () => expect.fail("timed out") });
		const abort = new AbortController();
		let settled = false;
		const p = a.request("x", {}, { noTimeout: true, signal: abort.signal }).catch((e: unknown) => {
			settled = true;
			throw e;
		});
		await vi.advanceTimersByTimeAsync(60_000);
		expect(settled).toBe(false);
		const failed = expect(p).rejects.toMatchObject({ code: "cancelled" });
		abort.abort();
		await failed;
		expect(sent.some((t) => JSON.parse(t).type === "cancel")).toBe(true);
	});

	it("caps concurrently assembling messages at 8 per peer and answers the 9th with an error", () => {
		const got: Record<string, unknown>[] = [];
		const b = new PeerRpc({ peerId: "A", send: (t) => void got.push(JSON.parse(t)), methods: () => new Map(), isOpen: () => true });
		for (let i = 1; i <= 9; i++) b.receive(JSON.stringify({ id: `p${i}`, type: "part", seq: 0, last: false, chunk: "x" }));
		expect(got).toEqual([{ id: "p9", type: "res", error: expect.objectContaining({ code: "too_large" }) }]);
	});

	it("caps the characters buffered from parts at 32M", () => {
		const got: Record<string, unknown>[] = [];
		const b = new PeerRpc({ peerId: "A", send: (t) => void got.push(JSON.parse(t)), methods: () => new Map(), isOpen: () => true });
		const chunk = "x".repeat(4 * 1024 * 1024);
		for (let seq = 0; seq < 9; seq++) b.receive(JSON.stringify({ id: "big", type: "part", seq, last: false, chunk }));
		expect(got).toEqual([{ id: "big", type: "res", error: expect.objectContaining({ code: "too_large" }) }]);
		// The buffer was freed: a small message assembles again.
		for (let i = 1; i <= 8; i++) b.receive(JSON.stringify({ id: `s${i}`, type: "part", seq: 0, last: false, chunk: "x" }));
		expect(got).toHaveLength(1);
	});

	it("an over-limit answer fails the local request instead of answering the peer", async () => {
		const got: Record<string, unknown>[] = [];
		const a = new PeerRpc({ peerId: "B", send: (t) => void got.push(JSON.parse(t)), methods: () => new Map(), isOpen: () => true });
		const p = a.request("x", {});
		const failed = expect(p).rejects.toMatchObject({ code: "too_large" });
		const chunk = "x".repeat(4 * 1024 * 1024);
		for (let seq = 0; seq < 9; seq++) a.receive(JSON.stringify({ id: "r1", type: "part", of: "res", seq, last: false, chunk }));
		await failed;
		expect(got.filter((f) => f.type === "res")).toEqual([]);
	});

	it("rejects a request whose id is still being served", async () => {
		let calls = 0;
		const got: Record<string, unknown>[] = [];
		const b = new PeerRpc({ peerId: "A", send: (t) => void got.push(JSON.parse(t)), methods: () => new Map([["hang", { handler: () => (calls++, new Promise(() => {})) }]]), isOpen: () => true });
		b.receive(JSON.stringify({ id: "r1", type: "req", method: "hang", params: {} }));
		b.receive(JSON.stringify({ id: "r1", type: "req", method: "hang", params: {} }));
		await new Promise((r) => setTimeout(r, 5));
		expect(calls).toBe(1);
		expect(got).toEqual([{ id: "r1", type: "res", error: expect.objectContaining({ code: "duplicate_id" }) }]);
		b.close();
	});

	it("tags parts with the inner frame type", async () => {
		const big = "x".repeat(PART_THRESHOLD * 2);
		const { a, sentByA } = wire({ echo: { handler: (p) => p } });
		await a.request("echo", { big });
		const parts = sentByA.map((t) => JSON.parse(t)).filter((f) => f.type === "part");
		expect(parts.every((f) => f.of === "req")).toBe(true);
	});
});
