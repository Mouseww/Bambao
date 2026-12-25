import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Api, type AssistantMessageEvent, type Model, type SimpleStreamOptions, type TranscriptContext } from "@earendil-works/pi-ai";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { decodeError } from "@bambao/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { PeerRpcError } from "../src/devices/peer-rpc.ts";
import { createDeviceProvider, type DeviceLink, type DeviceStatus, streamFromDevice, toPiModel } from "../src/devices/pi-provider.ts";
import type { DeviceModel, PiStreamParams } from "../src/devices/pi-wire.ts";
import { reply } from "./devices-pi-fakes.ts";

const dm = (over: Partial<DeviceModel> = {}): DeviceModel => ({ provider: "gw", id: "m1", name: "M One", reasoning: true, input: ["text"], contextWindow: 1000, maxTokens: 100, cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 }, thinkingLevels: ["off", "minimal", "low", "medium", "high", "xhigh"], credential: "apiKey", ...over });
const spec = { deviceId: "sid-b", name: "Studio PC" };
const piModel = (): Model<Api> => toPiModel("sid-b", dm());
const ctx = (): TranscriptContext => ({ messages: [{ role: "user", content: "hi", timestamp: 1 }] }) as unknown as TranscriptContext;

interface Call {
	params: PiStreamParams;
	signal: AbortSignal;
	onEvent: (d: unknown) => void;
	resolve: (v: unknown) => void;
	reject: (e: unknown) => void;
}

function fakeLink(status: DeviceStatus = "ready") {
	const calls: Call[] = [];
	const resets: string[] = [];
	const link: DeviceLink = {
		status: () => status,
		stream: (_id, params, opts) => new Promise((resolve, reject) => calls.push({ params, signal: opts.signal, onEvent: opts.onEvent, resolve, reject })),
		resetSession: (id) => void resets.push(id),
	};
	return { link, calls, resets };
}

async function collect(s: AsyncIterable<AssistantMessageEvent>): Promise<AssistantMessageEvent[]> {
	const out: AssistantMessageEvent[] = [];
	for await (const e of s) out.push(e);
	return out;
}

const codeOf = (m: string | undefined) => decodeError(m ?? "")?.code;
const tick = () => new Promise((r) => setTimeout(r, 0));

describe("device provider stream", () => {
	it("forwards events with a rebuilt partial and rewrites the final message to the device provider", async () => {
		const { link, calls } = fakeLink();
		const s = streamFromDevice(spec, link, piModel(), ctx(), { reasoning: "high", apiKey: "device", headers: { a: "b" }, sessionId: "s1" } as SimpleStreamOptions);
		const events = collect(s);
		await tick();
		const call = calls[0];
		expect(call?.params).toEqual({ provider: "gw", id: "m1", messages: ctx().messages, options: { reasoning: "high", sessionId: "s1" } });
		call?.onEvent({ type: "start", partial: reply("") });
		call?.onEvent({ type: "keepalive" });
		call?.onEvent({ type: "toolcall_start", contentIndex: 0, block: { type: "toolCall", id: "c1", name: "read", arguments: {} } });
		call?.onEvent({ type: "toolcall_delta", contentIndex: 0, delta: '{"path":"a' });
		call?.onEvent({ type: "toolcall_end", contentIndex: 0, toolCall: { type: "toolCall", id: "c1", name: "read", arguments: { path: "a.ts" } } });
		const final = reply("", { stopReason: "toolUse", content: [{ type: "toolCall", id: "c1", name: "read", arguments: { path: "a.ts" } }] });
		call?.onEvent({ type: "done", reason: "toolUse", message: final });
		call?.resolve(final);
		const got = await events;
		expect(got.map((e) => e.type)).toEqual(["start", "toolcall_start", "toolcall_delta", "toolcall_end", "done"]);
		expect(got[0]).toMatchObject({ partial: { provider: "device:sid-b", model: "gw/m1", api: "bambao-device" } });
		expect(got[1]).not.toHaveProperty("block");
		expect(got[2]).toMatchObject({ partial: { content: [{ type: "toolCall", id: "c1", name: "read", arguments: { path: "a" } }] } });
		const done = got[4] as Extract<AssistantMessageEvent, { type: "done" }>;
		expect(done.message).toMatchObject({ provider: "device:sid-b", model: "gw/m1", api: "bambao-device", stopReason: "toolUse" });
		// Usage and cost stay as B counted them.
		expect(done.message.usage).toEqual(final.usage);
		expect((await s.result()).provider).toBe("device:sid-b");
	});

	it("ends with an error at once when the device is offline or not open", async () => {
		for (const [status, code] of [
			["offline", "deviceModelOffline"],
			["not_open", "deviceModelNotOpen"],
		] as const) {
			const { link, calls } = fakeLink(status);
			const got = await collect(streamFromDevice(spec, link, piModel(), ctx(), undefined, undefined, 0));
			expect(calls).toHaveLength(0);
			expect(got).toHaveLength(1);
			const e = got[0] as Extract<AssistantMessageEvent, { type: "error" }>;
			expect(e.type).toBe("error");
			expect(codeOf(e.error.errorMessage)).toBe(code);
			expect(decodeError(e.error.errorMessage ?? "")?.params.device).toBe("Studio PC");
			expect(e.error.provider).toBe("device:sid-b");
		}
	});

	it("waits for a device that is reconnecting, then sends the request", async () => {
		const { link, calls } = fakeLink();
		let status: DeviceStatus = "offline";
		const events = collect(streamFromDevice(spec, { ...link, status: () => status }, piModel(), ctx(), undefined, undefined, 2000));
		await tick();
		expect(calls).toHaveLength(0);
		status = "ready";
		await new Promise((r) => setTimeout(r, 300));
		expect(calls).toHaveLength(1);
		calls[0]?.onEvent({ type: "done", reason: "stop", message: reply("x") });
		expect((await events).at(-1)?.type).toBe("done");
	});

	it("stops waiting for the device when aborted", async () => {
		const { link, calls } = fakeLink("offline");
		const abort = new AbortController();
		const events = collect(streamFromDevice(spec, link, piModel(), ctx(), { signal: abort.signal }));
		abort.abort();
		expect((await events).at(-1)).toMatchObject({ type: "error", reason: "aborted" });
		expect(calls).toHaveLength(0);
	});

	it("maps peer errors to the app's messages", async () => {
		const cases: [string, string | undefined][] = [
			["not_open", "deviceModelNotOpen"],
			["device_offline", "deviceModelOffline"],
			["model_not_found", "deviceModelGone"],
			["busy", "deviceModelBusy"],
			["weird", undefined],
		];
		for (const [peerCode, code] of cases) {
			const { link, calls } = fakeLink();
			const s = streamFromDevice(spec, link, piModel(), ctx(), undefined);
			const events = collect(s);
			await tick();
			calls[0]?.reject(new PeerRpcError(peerCode, `msg ${peerCode}`));
			const [e] = (await events) as Extract<AssistantMessageEvent, { type: "error" }>[];
			if (code) expect(codeOf(e?.error.errorMessage)).toBe(code);
			else expect(e?.error.errorMessage).toBe("msg weird");
		}
	});

	it("gives up when nothing arrives for the idle window, and drops the session", async () => {
		const { link, calls, resets } = fakeLink();
		const s = streamFromDevice(spec, link, piModel(), ctx(), undefined, 40);
		const events = collect(s);
		await tick();
		calls[0]?.onEvent({ type: "start", partial: reply("") });
		// Keepalives keep it going past the window.
		for (let i = 0; i < 3; i++) {
			await new Promise((r) => setTimeout(r, 25));
			calls[0]?.onEvent({ type: "keepalive" });
		}
		expect(calls[0]?.signal.aborted).toBe(false);
		const got = await events;
		const last = got.at(-1) as Extract<AssistantMessageEvent, { type: "error" }>;
		expect(last.type).toBe("error");
		expect(codeOf(last.error.errorMessage)).toBe("deviceModelOffline");
		expect(calls[0]?.signal.aborted).toBe(true);
		expect(resets).toEqual(["sid-b"]);
	});

	it("aborting cancels the request and ends with an aborted error", async () => {
		const { link, calls } = fakeLink();
		const abort = new AbortController();
		const s = streamFromDevice(spec, link, piModel(), ctx(), { signal: abort.signal });
		const events = collect(s);
		await tick();
		calls[0]?.onEvent({ type: "start", partial: reply("") });
		calls[0]?.onEvent({ type: "text_start", contentIndex: 0 });
		calls[0]?.onEvent({ type: "text_delta", contentIndex: 0, delta: "par" });
		abort.abort();
		const got = await events;
		const last = got.at(-1) as Extract<AssistantMessageEvent, { type: "error" }>;
		expect(last).toMatchObject({ type: "error", reason: "aborted", error: { stopReason: "aborted", content: [{ type: "text", text: "par" }] } });
		expect(calls[0]?.signal.aborted).toBe(true);
	});

	it("L2: ignores a second start event", async () => {
		const { link, calls } = fakeLink();
		const s = streamFromDevice(spec, link, piModel(), ctx(), undefined);
		const events = collect(s);
		await tick();
		calls[0]?.onEvent({ type: "start", partial: reply("") });
		calls[0]?.onEvent({ type: "text_start", contentIndex: 0 });
		calls[0]?.onEvent({ type: "text_delta", contentIndex: 0, delta: "ab" });
		calls[0]?.onEvent({ type: "start", partial: reply("") });
		calls[0]?.onEvent({ type: "text_delta", contentIndex: 0, delta: "c" });
		calls[0]?.onEvent({ type: "done", reason: "stop", message: reply("abc") });
		const got = await events;
		expect(got.filter((e) => e.type === "start")).toHaveLength(1);
		expect(got.at(-2)).toMatchObject({ type: "text_delta", partial: { content: [{ type: "text", text: "abc" }] } });
	});

	it("L3: each failure gets its own usage object", async () => {
		const usages: unknown[] = [];
		for (let i = 0; i < 2; i++) {
			const { link } = fakeLink("offline");
			const [e] = (await collect(streamFromDevice(spec, link, piModel(), ctx(), undefined, undefined, 0))) as Extract<AssistantMessageEvent, { type: "error" }>[];
			usages.push(e?.error.usage);
		}
		expect(usages[0]).not.toBe(usages[1]);
		(usages[0] as { input: number }).input = 99;
		expect((usages[1] as { input: number }).input).toBe(0);
	});

	it("L4: finishing on a done or error event aborts the request, so it never lingers", async () => {
		for (const type of ["done", "error"] as const) {
			const { link, calls } = fakeLink();
			const events = collect(streamFromDevice(spec, link, piModel(), ctx(), undefined));
			await tick();
			calls[0]?.onEvent({ type: "start", partial: reply("") });
			if (type === "done") calls[0]?.onEvent({ type: "done", reason: "stop", message: reply("x") });
			else calls[0]?.onEvent({ type: "error", reason: "error", error: reply("", { stopReason: "error", errorMessage: "bad" }) });
			await events;
			expect(calls[0]?.signal.aborted).toBe(true);
		}
	});

	it("L7: a device with an incompatible version fails with a version error without asking it", async () => {
		const { link, calls } = fakeLink();
		const [e] = (await collect(streamFromDevice({ ...spec, incompatible: true }, link, piModel(), ctx(), undefined))) as Extract<AssistantMessageEvent, { type: "error" }>[];
		expect(codeOf(e?.error.errorMessage)).toBe("deviceModelVersion");
		expect(calls).toHaveLength(0);
	});
});

describe("toPiModel", () => {
	it("names the model <B provider>/<B id> under device:<id> and keeps B's limits and levels", () => {
		const m = toPiModel("sid-b", dm());
		expect(m).toMatchObject({ id: "gw/m1", name: "M One", provider: "device:sid-b", api: "bambao-device", baseUrl: "device://sid-b", reasoning: true, contextWindow: 1000, maxTokens: 100, cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 } });
		expect((m as { thinkingLevelMap?: Record<string, unknown> }).thinkingLevelMap).toEqual({ xhigh: "xhigh", max: null });
	});
});

describe("device provider in PI's model runtime", () => {
	const dirs: string[] = [];
	afterEach(async () => {
		for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
	});

	it("counts as configured at once, and re-registering the same id replaces its models", async () => {
		const dir = await mkdtemp(join(tmpdir(), "devmodels-"));
		dirs.push(dir);
		const rt = await ModelRuntime.create({ authPath: join(dir, "auth.json"), modelsPath: join(dir, "models.json") });
		const { link } = fakeLink();
		rt.registerNativeProvider(createDeviceProvider({ ...spec, models: [dm()] }, link));
		const first = (await rt.getAvailable("device:sid-b")).map((m) => m.id);
		expect(first).toEqual(["gw/m1"]);
		expect(rt.getModel("device:sid-b", "gw/m1")).toBeTruthy();
		rt.registerNativeProvider(createDeviceProvider({ ...spec, models: [dm({ id: "m2", name: "M Two" })] }, link));
		expect((await rt.getAvailable("device:sid-b")).map((m) => m.id)).toEqual(["gw/m2"]);
		rt.unregisterProvider("device:sid-b");
		expect(await rt.getAvailable("device:sid-b")).toEqual([]);
	});
});
