import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { HubEvent, PeerDevice } from "../src/devices/device-hub.ts";
import { DeviceModelsCache } from "../src/devices/device-models-cache.ts";
import { DeviceModels, parseModelsResult } from "../src/devices/device-models.ts";
import { PeerRpcError } from "../src/devices/peer-rpc.ts";
import type { DeviceProviderSpec } from "../src/devices/pi-provider.ts";
import type { DeviceModel } from "../src/devices/pi-wire.ts";

const dm = (id: string, over: Partial<DeviceModel> = {}): DeviceModel => ({ provider: "gw", id, name: id.toUpperCase(), reasoning: false, input: ["text"], contextWindow: 10, maxTokens: 5, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, thinkingLevels: ["off"], credential: "apiKey", ...over });

class FakeHub {
	devices: PeerDevice[] = [];
	epochs = new Map<string, number>();
	answers = new Map<string, () => unknown>();
	requests: string[] = [];
	private listeners = new Set<(e: HubEvent) => void>();
	peerDevices = () => this.devices;
	peerEpoch = (id: string) => this.epochs.get(id) ?? 0;
	subscribe(l: (e: HubEvent) => void) {
		this.listeners.add(l);
		return () => void this.listeners.delete(l);
	}
	async request(id: string, method: string): Promise<unknown> {
		this.requests.push(`${id}:${method}`);
		const a = this.answers.get(id);
		if (!a) throw new PeerRpcError("device_offline");
		return a();
	}
	emit(e: HubEvent) {
		for (const l of this.listeners) l(e);
	}
	set(d: PeerDevice) {
		this.devices = [...this.devices.filter((x) => x.id !== d.id), d];
		this.emit({ type: "changed" });
	}
}

const dirs: string[] = [];
const instances: DeviceModels[] = [];
afterEach(async () => {
	for (const m of instances.splice(0)) m.stop();
	for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});

async function setup(opts: { cached?: unknown; piVersion?: string; retryMs?: number } = {}) {
	const dir = await mkdtemp(join(tmpdir(), "devmodels-"));
	dirs.push(dir);
	const file = join(dir, "device-models.json");
	if (opts.cached) await writeFile(file, JSON.stringify(opts.cached));
	const hub = new FakeHub();
	const applied: DeviceProviderSpec[][] = [];
	const logs: string[] = [];
	let changes = 0;
	const models = new DeviceModels({
		hub,
		cache: new DeviceModelsCache(file),
		piVersion: opts.piVersion ?? "1.7.0",
		apply: (s) => void applied.push(s),
		onChanged: () => void changes++,
		log: (m) => void logs.push(m),
		...(opts.retryMs !== undefined ? { retryMs: opts.retryMs } : {}),
	});
	instances.push(models);
	const settle = () => new Promise((r) => setTimeout(r, 20));
	return { hub, models, applied, file, logs, changes: () => changes, settle, last: () => applied.at(-1) ?? [] };
}

describe("DeviceModels", () => {
	it("registers the cached lists at start, before any device answers", async () => {
		const t = await setup({ cached: { "sid-b": { name: "Studio", piVersion: "1.6.0", models: [dm("m1")], at: 1 }, junk: { name: 1 } } });
		await t.models.start();
		expect(t.last()).toEqual([{ deviceId: "sid-b", name: "Studio", models: [dm("m1")] }]);
		expect(t.changes()).toBe(0);
	});

	it("asks an online, open device for its models and registers them; offline or closed ones are not asked", async () => {
		const t = await setup();
		t.hub.answers.set("sid-b", () => ({ piVersion: "1.7.2", models: [dm("m1"), { bad: true }] }));
		await t.models.start();
		t.hub.set({ id: "sid-c", name: "Laptop", online: false, open: true });
		t.hub.set({ id: "sid-d", name: "Closed", online: true, open: false });
		t.hub.set({ id: "sid-b", name: "Studio", online: true, open: true });
		await t.settle();
		expect(t.hub.requests).toEqual(["sid-b:pi.models"]);
		expect(t.last()).toEqual([{ deviceId: "sid-b", name: "Studio", models: [dm("m1")] }]);
		expect(t.changes()).toBe(1);
		const disk = JSON.parse(await readFile(t.file, "utf8"));
		expect(disk["sid-b"]).toMatchObject({ name: "Studio", piVersion: "1.7.2", models: [dm("m1")] });
	});

	it("replaces a device's list on refresh and keeps it when the device goes offline", async () => {
		const t = await setup();
		let list = [dm("m1")];
		t.hub.answers.set("sid-b", () => ({ piVersion: "1.7.0", models: list }));
		await t.models.start();
		t.hub.set({ id: "sid-b", name: "Studio", online: true, open: true });
		await t.settle();
		list = [dm("m2")];
		await t.models.refresh("sid-b");
		expect(t.last()[0]?.models).toEqual([dm("m2")]);
		const count = t.applied.length;
		t.hub.set({ id: "sid-b", name: "Studio", online: false, open: true });
		await t.settle();
		expect(t.applied.length).toBe(count);
		expect(t.models.status("sid-b")).toBe("offline");
		expect(t.models.online("sid-b")).toBe(false);
	});

	it("asks again on a rename and after a new handshake", async () => {
		const t = await setup();
		t.hub.answers.set("sid-b", () => ({ piVersion: "1.7.0", models: [dm("m1")] }));
		await t.models.start();
		t.hub.set({ id: "sid-b", name: "Studio", online: true, open: true });
		await t.settle();
		t.hub.set({ id: "sid-b", name: "Studio 2", online: true, open: true });
		await t.settle();
		expect(t.last()[0]?.name).toBe("Studio 2");
		t.hub.epochs.set("sid-b", 5);
		t.hub.emit({ type: "established", id: "sid-b" });
		await t.settle();
		expect(t.hub.requests).toHaveLength(3);
		// Nothing new: no further asks.
		t.hub.emit({ type: "changed" });
		await t.settle();
		expect(t.hub.requests).toHaveLength(3);
	});

	it("drops a revoked device from the registry and the cache", async () => {
		const t = await setup({ cached: { "sid-b": { name: "Studio", piVersion: "1.7.0", models: [dm("m1")], at: 1 } } });
		await t.models.start();
		t.hub.emit({ type: "revoked", id: "sid-b" });
		await t.settle();
		expect(t.last()).toEqual([]);
		expect(t.changes()).toBe(1);
		expect(JSON.parse(await readFile(t.file, "utf8"))).toEqual({});
	});

	it("does not use a device whose PI has another major version", async () => {
		const t = await setup({ piVersion: "1.7.0" });
		t.hub.answers.set("sid-b", () => ({ piVersion: "2.0.0", models: [dm("m1")] }));
		await t.models.start();
		t.hub.set({ id: "sid-b", name: "Studio", online: true, open: true });
		await t.settle();
		expect(t.last()).toEqual([]);
	});

	it("a failed ask keeps the last list", async () => {
		const t = await setup({ cached: { "sid-b": { name: "Studio", piVersion: "1.7.0", models: [dm("m1")], at: 1 } } });
		t.hub.answers.set("sid-b", () => {
			throw new PeerRpcError("not_open");
		});
		await t.models.start();
		t.hub.set({ id: "sid-b", name: "Studio", online: true, open: true });
		await t.settle();
		expect(t.last()[0]?.models).toEqual([dm("m1")]);
	});

	it("M3: a refresh asked while one is running runs again after it", async () => {
		const t = await setup();
		let list = [dm("m1")];
		let release: (() => void) | undefined;
		t.hub.answers.set("sid-b", () => {
			const now = list;
			return new Promise((r) => (release = () => r({ piVersion: "1.7.0", models: now })));
		});
		t.hub.devices = [{ id: "sid-b", name: "Studio", online: true, open: true }];
		await t.models.start();
		await t.settle();
		expect(t.hub.requests).toHaveLength(1);
		list = [dm("m2")];
		void t.models.refresh("sid-b");
		await t.settle();
		expect(t.hub.requests).toHaveLength(1);
		release?.();
		await t.settle();
		expect(t.hub.requests).toHaveLength(2);
		release?.();
		await t.settle();
		expect(t.last()[0]?.models).toEqual([dm("m2")]);
	});

	it("M3: a failed ask of an online, open device is retried once after a short delay", async () => {
		const t = await setup({ retryMs: 10 });
		let fails = 1;
		t.hub.answers.set("sid-b", () => {
			if (fails-- > 0) throw new PeerRpcError("timeout");
			return { piVersion: "1.7.0", models: [dm("m1")] };
		});
		t.hub.devices = [{ id: "sid-b", name: "Studio", online: true, open: true }];
		await t.models.start();
		await t.settle();
		await t.settle();
		expect(t.hub.requests).toHaveLength(2);
		expect(t.last()[0]?.models).toEqual([dm("m1")]);
		// Failing every time: still only one retry.
		const u = await setup({ retryMs: 10 });
		u.hub.answers.set("sid-b", () => {
			throw new PeerRpcError("timeout");
		});
		u.hub.devices = [{ id: "sid-b", name: "Studio", online: true, open: true }];
		await u.models.start();
		await new Promise((r) => setTimeout(r, 80));
		expect(u.hub.requests).toHaveLength(2);
	});

	it("M4: a device revoked while its list is on the way is not brought back", async () => {
		const t = await setup();
		let release: (() => void) | undefined;
		t.hub.answers.set("sid-b", () => new Promise((r) => (release = () => r({ piVersion: "1.7.0", models: [dm("m1")] }))));
		t.hub.devices = [{ id: "sid-b", name: "Studio", online: true, open: true }];
		await t.models.start();
		await t.settle();
		t.hub.emit({ type: "revoked", id: "sid-b" });
		release?.();
		await t.settle();
		expect(t.last()).toEqual([]);
		const disk = await readFile(t.file, "utf8").catch(() => "{}");
		expect(JSON.parse(disk)).toEqual({});
		t.hub.answers.set("sid-b", () => ({ piVersion: "1.7.0", models: [dm("m1")] }));
		await t.models.refresh("sid-b");
		await t.settle();
		expect(t.last()).toEqual([]);
	});

	it("M5: cached models are checked like live ones; bad ones are dropped", async () => {
		const t = await setup({ cached: { "sid-b": { name: "Studio", piVersion: "1.7.0", models: [dm("m1"), { bad: true }, { provider: "p", id: "i", contextWindow: "x", input: ["audio"] }], at: 1 } } });
		await t.models.start();
		const models = t.last()[0]?.models ?? [];
		expect(models.map((m) => m.id)).toEqual(["m1", "i"]);
		expect(models[1]).toMatchObject({ contextWindow: 0, input: [], credential: "apiKey" });
	});

	it("L6: a failed apply is tried again, and nothing is applied after stop", async () => {
		const dir = await mkdtemp(join(tmpdir(), "devmodels-"));
		dirs.push(dir);
		const hub = new FakeHub();
		hub.answers.set("sid-b", () => ({ piVersion: "1.7.0", models: [dm("m1")] }));
		let calls = 0;
		let failNext = false;
		const models = new DeviceModels({
			hub,
			cache: new DeviceModelsCache(join(dir, "device-models.json")),
			piVersion: "1.7.0",
			apply: () => {
				calls++;
				if (failNext) {
					failNext = false;
					throw new Error("boom");
				}
			},
			onChanged: () => {},
		});
		await models.start();
		failNext = true;
		await models.refresh("sid-b");
		await models.refresh("sid-b");
		expect(calls).toBe(3);
		models.stop();
		hub.answers.set("sid-b", () => ({ piVersion: "1.7.0", models: [dm("m2")] }));
		await models.refresh("sid-b");
		expect(calls).toBe(3);
	});

	it("L7: a cached device with another major version stays registered, marked incompatible; the mismatch is logged once", async () => {
		const t = await setup({ cached: { "sid-b": { name: "Studio", piVersion: "2.0.0", models: [dm("m1")], at: 1 } } });
		t.hub.answers.set("sid-b", () => ({ piVersion: "2.0.1", models: [dm("m9")] }));
		await t.models.start();
		expect(t.last()).toEqual([{ deviceId: "sid-b", name: "Studio", models: [dm("m1")], incompatible: true }]);
		t.hub.set({ id: "sid-b", name: "Studio", online: true, open: true });
		await t.settle();
		await t.models.refresh("sid-b");
		await t.models.refresh("sid-b");
		expect(t.last()[0]).toMatchObject({ models: [dm("m1")], incompatible: true });
		expect(t.logs.filter((l) => l.includes("not using the models of sid-b"))).toHaveLength(1);
	});

	it("reports whether a device can take a request", async () => {
		const t = await setup();
		t.hub.devices = [
			{ id: "a", name: "A", online: true, open: true },
			{ id: "b", name: "B", online: true, open: false },
		];
		expect([t.models.status("a"), t.models.status("b"), t.models.status("c")]).toEqual(["ready", "not_open", "offline"]);
	});
});

describe("parseModelsResult", () => {
	it("rejects what is not a model list", () => {
		expect(parseModelsResult(null)).toBeUndefined();
		expect(parseModelsResult({ piVersion: 1, models: [] })).toBeUndefined();
		expect(parseModelsResult({ piVersion: "1", models: [{ provider: "p", id: "i", credential: "subscription" }] })?.models[0]).toMatchObject({ name: "i", credential: "subscription", input: ["text"] });
	});
});
