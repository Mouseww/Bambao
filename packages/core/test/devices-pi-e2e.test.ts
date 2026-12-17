import { type Api, type AssistantMessageEvent, createAssistantMessageEventStream, type Model, type TranscriptContext } from "@earendil-works/pi-ai";
import { decodeError } from "@bambao/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { generateDeviceKey } from "../src/center-device-key.ts";
import { DeviceHub } from "../src/devices/device-hub.ts";
import { DeviceModels } from "../src/devices/device-models.ts";
import type { CachedDeviceModels } from "../src/devices/device-models-cache.ts";
import { type DeviceLink, type DeviceProviderSpec, streamFromDevice, toPiModel } from "../src/devices/pi-provider.ts";
import { type PiServeSource, registerPiServe } from "../src/devices/pi-serve.ts";
import { PI_STREAM_METHOD } from "../src/devices/pi-wire.ts";
import { FakeCenter, FakeConn, until } from "./devices-fake-center.ts";
import { model, reply, textStream } from "./devices-pi-fakes.ts";

const hubs: DeviceHub[] = [];
const stops: (() => void)[] = [];
afterEach(() => {
	for (const s of stops.splice(0)) s();
	for (const h of hubs.splice(0)) h.stop();
});

function makeHub(center: FakeCenter, sid: string) {
	const key = generateDeviceKey();
	center.keys.set(sid, key);
	let open = true;
	const hub = new DeviceHub({
		credentials: async () => ({ url: "wss://center.test/api/v1/devices/link", token: "t", sid, key }),
		signedIn: async () => true,
		isOpen: () => open,
		appVersion: "0.52.0",
		name: () => `PC-${sid}`,
		onChanged: () => {},
		factory: () => {
			const c = new FakeConn(sid);
			center.connect(c);
			return c;
		},
	});
	hubs.push(hub);
	return {
		hub,
		setOpen: (v: boolean) => {
			open = v;
			hub.openChanged();
		},
	};
}

function memoryCache() {
	const data: Record<string, CachedDeviceModels> = {};
	return { data, read: async () => ({ ...data }), put: async (id: string, e: CachedDeviceModels) => void (data[id] = e), remove: async (id: string) => void delete data[id] };
}

const ctx = (): TranscriptContext => ({ messages: [{ role: "user", content: "hello", timestamp: 1 }] }) as unknown as TranscriptContext;

async function collect(s: AsyncIterable<AssistantMessageEvent>): Promise<AssistantMessageEvent[]> {
	const out: AssistantMessageEvent[] = [];
	for await (const e of s) out.push(e);
	return out;
}

async function pair(streamSimple?: PiServeSource["streamSimple"]) {
	const center = new FakeCenter();
	const a = makeHub(center, "sid-a");
	const b = makeHub(center, "sid-b");
	const models = [model("gw", "m1")];
	const source: PiServeSource = {
		version: () => "1.7.0",
		available: async () => models,
		hidden: () => [],
		isSubscription: () => false,
		thinkingLevels: () => ["off", "low"],
		getModel: (p, id) => models.find((m) => m.provider === p && m.id === id),
		streamSimple: streamSimple ?? (() => textStream("hi from B")),
	};
	stops.push(registerPiServe(b.hub, source));
	let specs: DeviceProviderSpec[] = [];
	const deviceModels = new DeviceModels({ hub: a.hub, cache: memoryCache(), piVersion: "1.7.1", apply: (s) => void (specs = s), onChanged: () => {} });
	stops.push(() => deviceModels.stop());
	const link: DeviceLink = {
		status: (id) => deviceModels.status(id),
		stream: (id, params, { signal, onEvent }) => a.hub.request(id, PI_STREAM_METHOD, params, { noTimeout: true, signal, onEvent }),
		resetSession: (id) => a.hub.resetSession(id),
	};
	await deviceModels.start();
	a.hub.start();
	b.hub.start();
	await until(() => specs.length === 1);
	return { a, b, link, specs: () => specs, deviceModels };
}

describe("PI models over the device channel", () => {
	it("A lists B's models and streams one through the relay", async () => {
		const p = await pair();
		const spec = p.specs()[0];
		expect(spec).toMatchObject({ deviceId: "sid-b", name: "PC-sid-b", models: [{ provider: "gw", id: "m1", credential: "apiKey" }] });
		const m: Model<Api> = toPiModel("sid-b", spec?.models[0] as NonNullable<typeof spec>["models"][number]);
		const s = streamFromDevice({ deviceId: "sid-b", name: "PC-sid-b" }, p.link, m, ctx(), undefined);
		const events = await collect(s);
		expect(events.map((e) => e.type)).toEqual(["start", "text_start", "text_delta", "text_end", "done"]);
		const final = await s.result();
		expect(final).toMatchObject({ provider: "device:sid-b", model: "gw/m1", api: "bambao-device", content: [{ type: "text", text: "hi from B" }] });
		// B shows it is running for A.
		const serving = (await p.b.hub.state()).serving;
		expect(serving).toEqual([expect.objectContaining({ deviceId: "sid-a", sessions: 1, models: ["m1 name"] })]);
	});

	it("reports not open once B closes, without asking B", async () => {
		const p = await pair();
		p.b.setOpen(false);
		await until(() => p.deviceModels.status("sid-b") === "not_open");
		const m = toPiModel("sid-b", p.specs()[0]?.models[0] as NonNullable<ReturnType<typeof p.specs>[number]>["models"][number]);
		const [e] = (await collect(streamFromDevice({ deviceId: "sid-b", name: "PC-sid-b" }, p.link, m, ctx(), undefined))) as Extract<AssistantMessageEvent, { type: "error" }>[];
		expect(decodeError(e?.error.errorMessage ?? "")?.code).toBe("deviceModelNotOpen");
		// The models stay registered.
		expect(p.specs()).toHaveLength(1);
	});

	it("aborting on A cancels the model request on B", async () => {
		let bSignal: AbortSignal | undefined;
		const p = await pair((_m, _c, options) => {
			bSignal = options.signal;
			const s = createAssistantMessageEventStream();
			queueMicrotask(() => s.push({ type: "start", partial: reply("") }));
			return s;
		});
		const m = toPiModel("sid-b", p.specs()[0]?.models[0] as NonNullable<ReturnType<typeof p.specs>[number]>["models"][number]);
		const abort = new AbortController();
		const s = streamFromDevice({ deviceId: "sid-b", name: "PC-sid-b" }, p.link, m, ctx(), { signal: abort.signal });
		const events = collect(s);
		await until(() => bSignal !== undefined);
		abort.abort();
		const got = await events;
		expect(got.at(-1)).toMatchObject({ type: "error", reason: "aborted" });
		await until(() => bSignal?.aborted === true);
	});
});
