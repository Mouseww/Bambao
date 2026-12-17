import { describe, expect, it } from "vitest";
import type { ModelInfo } from "@bambao/protocol";
import { credentialKey, deviceTag, groupModels } from "../src/lib/device-models.ts";

const local = (provider: string, id: string): ModelInfo => ({ provider, id, name: id, reasoning: false, vision: false, contextWindow: 128_000 });
const onDevice = (deviceId: string, name: string, id: string, online: boolean, credential: "apiKey" | "subscription" = "apiKey"): ModelInfo =>
	({ ...local(`device:${deviceId}`, id), device: { id: deviceId, name, online }, credential }) as ModelInfo;

const text = (m: ModelInfo) => `${m.provider} ${m.id} ${m.name}`;

describe("groupModels", () => {
	it("lists local providers first, then one group per online device", () => {
		const models = [onDevice("d1", "台式机", "openrouter/deepseek-v3", true), local("openrouter", "gpt-5"), local("gemini", "gemini-2.5-pro"), onDevice("d1", "台式机", "gemini/flash", true, "subscription"), local("openrouter", "qwen3")];
		const groups = groupModels(models, "", text);
		expect(groups.map((g) => g.key)).toEqual(["openrouter", "gemini", "device:d1"]);
		expect(groups[0]?.models.map((m) => m.id)).toEqual(["gpt-5", "qwen3"]);
		expect(groups[2]?.device).toEqual({ id: "d1", name: "台式机", online: true });
		expect(groups[2]?.models).toHaveLength(2);
		expect(groups[0]?.device).toBeUndefined();
	});

	it("leaves out models of offline devices", () => {
		const groups = groupModels([local("openrouter", "gpt-5"), onDevice("d2", "笔记本", "x/y", false)], "", text);
		expect(groups.map((g) => g.key)).toEqual(["openrouter"]);
	});

	it("matches the device name in search", () => {
		const models = [local("openrouter", "gpt-5"), onDevice("d1", "Desktop", "openrouter/deepseek", true)];
		expect(groupModels(models, "desk", text).map((g) => g.key)).toEqual(["device:d1"]);
		expect(groupModels(models, "GPT", text).map((g) => g.key)).toEqual(["openrouter"]);
	});

	it("does not mutate the input", () => {
		const models = [local("a", "1"), local("a", "2")];
		const copy = structuredClone(models);
		groupModels(models, "", text);
		expect(models).toEqual(copy);
	});
});

describe("credentialKey", () => {
	it("labels device models by credential and skips local ones", () => {
		expect(credentialKey(onDevice("d", "n", "m", true, "apiKey"))).toBe("deviceApiKey");
		expect(credentialKey(onDevice("d", "n", "m", true, "subscription"))).toBe("deviceSubscription");
		expect(credentialKey(local("openrouter", "gpt-5"))).toBeNull();
	});
});

describe("deviceTag", () => {
	const models = [local("openrouter", "gpt-5"), onDevice("d1", "台式机", "x/y", false)];
	it("names the device of the current model even when it is offline", () => {
		expect(deviceTag({ provider: "device:d1", id: "x/y" }, models)).toBe("台式机");
	});
	it("is null for a local model, an unknown model or no model", () => {
		expect(deviceTag({ provider: "openrouter", id: "gpt-5" }, models)).toBeNull();
		expect(deviceTag({ provider: "device:d9", id: "z" }, models)).toBeNull();
		expect(deviceTag(null, models)).toBeNull();
	});
});
