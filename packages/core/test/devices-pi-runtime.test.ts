import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PiRuntime } from "../src/agent/pi/pi-runtime.ts";
import type { Runtime } from "../src/runtime.ts";
import type { DeviceModel } from "../src/devices/pi-wire.ts";

const AGENT_DIR_ENV = "PI_CODING_AGENT_DIR";
let root: string;
let previous: string | undefined;
let pi: PiRuntime;

const dm = (id: string, over: Partial<DeviceModel> = {}): DeviceModel => ({ provider: "gw", id, name: id.toUpperCase(), reasoning: true, input: ["text", "image"], contextWindow: 10, maxTokens: 5, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, thinkingLevels: ["off", "low", "high"], credential: "subscription", ...over });

let online = true;
const link = { status: () => "ready" as const, online: () => online, stream: async () => null, resetSession: () => {} };

beforeAll(async () => {
	root = await mkdtemp(join(tmpdir(), "devpi-"));
	previous = process.env[AGENT_DIR_ENV];
	process.env[AGENT_DIR_ENV] = join(root, "agent");
	const { PiRuntime } = await import("../src/agent/pi/pi-runtime.ts");
	pi = await PiRuntime.start({ runtime: {} as Runtime, cwd: root });
});

afterAll(async () => {
	if (previous === undefined) delete process.env[AGENT_DIR_ENV];
	else process.env[AGENT_DIR_ENV] = previous;
	await rm(root, { recursive: true, force: true }).catch(() => undefined);
});

describe("PiRuntime device providers", () => {
	it("lists device models with their device and credential, and drops devices no longer given", async () => {
		await pi.setDeviceProviders([{ deviceId: "sid-b", name: "Studio", models: [dm("m1"), dm("m2", { credential: "apiKey", reasoning: false, thinkingLevels: ["off"] })] }], link);
		// Configured as soon as registration resolves: a session reopened now gets its device model back.
		expect(pi.modelRuntime.hasConfiguredAuth("device:sid-b")).toBe(true);
		const models = (await pi.listModels({ mode: "native" })).filter((m) => m.provider.startsWith("device:"));
		expect(models).toEqual([
			{ provider: "device:sid-b", id: "gw/m1", name: "M1", reasoning: true, vision: true, contextWindow: 10, thinkingLevels: ["off", "low", "high"], device: { id: "sid-b", name: "Studio", online: true }, credential: "subscription" },
			{ provider: "device:sid-b", id: "gw/m2", name: "M2", reasoning: false, vision: true, contextWindow: 10, thinkingLevels: ["off"], device: { id: "sid-b", name: "Studio", online: true }, credential: "apiKey" },
		]);
		online = false;
		expect((await pi.listModels({ mode: "native" })).find((m) => m.id === "gw/m1")?.device?.online).toBe(false);
		expect(pi.getModel("device:sid-b", "gw/m1")).toBeTruthy();
		await pi.setDeviceProviders([], link);
		expect((await pi.listModels({ mode: "native" })).some((m) => m.provider.startsWith("device:"))).toBe(false);
	});

	it("M5: one bad device entry does not stop the others from registering", async () => {
		const bad = { deviceId: "sid-x", name: "Broken", models: null as unknown as DeviceModel[] };
		await expect(pi.setDeviceProviders([bad, { deviceId: "sid-b", name: "Studio", models: [dm("m1")] }], link)).resolves.toBeUndefined();
		expect(pi.getModel("device:sid-b", "gw/m1")).toBeTruthy();
		await pi.setDeviceProviders([], link);
	});

	it("offers its own models to other devices, never device ones", async () => {
		await pi.setDeviceProviders([{ deviceId: "sid-b", name: "Studio", models: [dm("m1")] }], link);
		const src = pi.deviceServeSource(() => []);
		expect(src.version()).toBe(pi.version);
		const { listDeviceModels } = await import("../src/devices/pi-serve.ts");
		const r = await listDeviceModels(src);
		expect(r.models.some((m) => m.provider.startsWith("device:"))).toBe(false);
	});
});
