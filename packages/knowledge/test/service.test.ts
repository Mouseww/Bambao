import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { KnowledgeStore } from "@bambao/plugin-sdk";
import { AppError, type GatewayConfig } from "@bambao/protocol";
import { describe, expect, it } from "vitest";
import { KnowledgeService } from "../src/service.ts";

const gateway = (id: string): GatewayConfig => ({ id, name: id, format: "openai-completions", baseUrl: "https://x.test/v1", auth: { type: "bearer" }, models: [] });

/** `rows` and `chars` are what the pretend model accepts per request and per input. */
async function setup({ rows = Infinity, chars = Infinity, status = 400 } = {}) {
	const dropped: string[] = [];
	const batches: number[] = [];
	const store: KnowledgeStore = {
		upsert: async () => {},
		search: async () => [],
		deleteDocument: async () => {},
		count: async () => 0,
		drop: async () => void dropped.push("drop"),
	};
	const service = new KnowledgeService({
		dataDir: await mkdtemp(join(tmpdir(), "kb-")),
		stores: () => new Map([["mem", async () => store]]),
		gateways: () => [gateway("a"), gateway("b")],
		embedFn: async (_g, _m, inputs) => {
			if (inputs.length > rows || inputs.some((t) => t.length > chars)) throw new AppError("embeddingFailed", { status, detail: "refused" });
			batches.push(inputs.length);
			return inputs.map(() => [1, 2, 3]);
		},
	});
	await service.load();
	const base = await service.create({ name: "kb", store: "mem", embedding: { gatewayId: "a", model: "m1" } });
	return { service, base, dropped, batches };
}

describe("KnowledgeService.ingest", () => {
	it("keeps every embeddings request within the strictest gateway cap", async () => {
		const { service, base, batches } = await setup();
		const doc = await service.ingest(base.id, "long", "公司法条文。".repeat(5000));
		expect(doc.chunks).toBeGreaterThan(20);
		expect(Math.max(...batches)).toBeLessThanOrEqual(10);
		expect(batches.reduce((a, b) => a + b, 0)).toBe(doc.chunks);
	});

	it("shrinks the batch for a model that takes fewer inputs", async () => {
		const { service, base, batches } = await setup({ rows: 4 });
		const doc = await service.ingest(base.id, "long", "公司法条文。".repeat(2000));
		expect(Math.max(...batches)).toBeLessThanOrEqual(4);
		expect(batches.reduce((a, b) => a + b, 0)).toBe(doc.chunks);
	});

	it("cuts finer for a model with a short input limit", async () => {
		const { service, base } = await setup({ chars: 500 });
		const doc = await service.ingest(base.id, "long", "公司法条文。".repeat(2000));
		expect(doc.chunks).toBeGreaterThan(30);
	});

	it("does not retry a failure that is not about the input", async () => {
		const { service, base, batches } = await setup({ rows: 1, status: 401 });
		await expect(service.ingest(base.id, "long", "公司法条文。".repeat(2000))).rejects.toThrow(/status=401/);
		expect(batches).toEqual([]);
	});
});

describe("KnowledgeService.update", () => {
	it("changes the embedding model of an empty base", async () => {
		const { service, base } = await setup();
		const out = await service.update(base.id, { embedding: { gatewayId: "b", model: " m2 " }, name: "renamed" });
		expect(out).toMatchObject({ name: "renamed", embedding: { gatewayId: "b", model: "m2" } });
	});

	it("refuses to swap the model once documents exist, but still allows renaming", async () => {
		const { service, base } = await setup();
		await service.ingest(base.id, "doc", "hello world");
		await expect(service.update(base.id, { embedding: { gatewayId: "a", model: "m2" } })).rejects.toThrow(/kbEmbeddingLocked/);
		expect(await service.update(base.id, { embedding: { gatewayId: "a", model: "m1" }, description: "d" })).toMatchObject({ description: "d" });
	});

	it("drops the old vector table when the model changes after documents were removed", async () => {
		const { service, base, dropped } = await setup();
		const doc = await service.ingest(base.id, "doc", "hello world");
		await service.removeDocument(base.id, doc.id);
		await service.update(base.id, { embedding: { gatewayId: "a", model: "m2" } });
		expect(dropped).toEqual(["drop"]);
	});

	it("rejects unknown gateways", async () => {
		const { service, base } = await setup();
		await expect(service.update(base.id, { embedding: { gatewayId: "zzz", model: "m" } })).rejects.toThrow(/embeddingGatewayMissing/);
	});
});
