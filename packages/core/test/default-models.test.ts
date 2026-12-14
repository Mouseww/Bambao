import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ConfigStore } from "../src/config.ts";

async function store() {
	const dir = await mkdtemp(join(tmpdir(), "bb-cfg-"));
	const s = new ConfigStore(dir);
	await s.load();
	return { s, file: s.path, dir };
}

describe("default models in config", () => {
	it("sets, clears and persists a place; ignores unknown places", async () => {
		const { s, file } = await store();
		await s.setDefaultModel("global", { provider: "bambao", id: "a" });
		await s.setDefaultModel("groups", { provider: "bambao", id: "b" });
		await s.setDefaultModel("nope", { provider: "x", id: "y" });
		expect(s.get().defaultModels).toEqual({ global: { provider: "bambao", id: "a" }, groups: { provider: "bambao", id: "b" } });
		await s.setDefaultModel("groups", null);
		expect(JSON.parse(await readFile(file, "utf8")).defaultModels).toEqual({ global: { provider: "bambao", id: "a" } });
	});
	it("drops malformed entries when loading", async () => {
		const { s, file, dir } = await store();
		await s.setDefaultModel("global", { provider: "p", id: "m" });
		const raw = JSON.parse(await readFile(file, "utf8"));
		raw.defaultModels = { global: { provider: "p", id: "m" }, groups: { provider: 1 }, bogus: { provider: "a", id: "b" } };
		await (await import("node:fs/promises")).writeFile(file, JSON.stringify(raw));
		const again = new ConfigStore(dir);
		await again.load();
		expect(again.get().defaultModels).toEqual({ global: { provider: "p", id: "m" } });
	});
});
