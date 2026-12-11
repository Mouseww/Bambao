import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MappingStore } from "../src/engine/store.ts";

const KEY = Buffer.alloc(32, 7);
let dir: string;

beforeEach(async () => {
	dir = await mkdtemp(join(tmpdir(), "veil-store-"));
});

afterEach(async () => {
	await rm(dir, { recursive: true, force: true });
});

const entriesIn = async (path: string) => Object.keys((JSON.parse(await readFile(path, "utf8")) as { entries: object }).entries);

describe("MappingStore writes", () => {
	it("serializes a burst of inserts once, with every entry", async () => {
		const path = join(dir, "m.json");
		const store = new MappingStore({ path, key: KEY, ttlDays: 0 });
		const stringify = JSON.stringify;
		let calls = 0;
		JSON.stringify = ((...args: Parameters<typeof stringify>) => {
			calls++;
			return stringify(...args);
		}) as typeof JSON.stringify;
		try {
			for (let i = 0; i < 2000; i++) store.getOrInsert("PHONE", `1380013${String(i).padStart(4, "0")}`);
			await store.flush();
		} finally {
			JSON.stringify = stringify;
		}
		expect(calls).toBe(1);
		expect(await entriesIn(path)).toHaveLength(2000);
	});

	it("keeps changes made while a write is running", async () => {
		const path = join(dir, "m.json");
		const store = new MappingStore({ path, key: KEY, ttlDays: 0 });
		store.getOrInsert("PHONE", "13800138000");
		await Promise.resolve();
		store.getOrInsert("PHONE", "13800138001");
		await store.flush();
		expect(await entriesIn(path)).toHaveLength(2);
	});

	it("evicts the oldest entries beyond the cap, also after a reload", async () => {
		const path = join(dir, "m.json");
		const store = new MappingStore({ path, key: KEY, ttlDays: 0, cap: 3 });
		const tokens = ["a", "b", "c", "d"].map((x) => store.getOrInsert("NAME", x));
		await store.flush();
		expect(store.lookup(tokens[0]!)).toBeUndefined();
		expect(store.lookup(tokens[3]!)).toBe("d");

		const again = new MappingStore({ path, key: KEY, ttlDays: 0, cap: 3 });
		await again.load();
		again.getOrInsert("NAME", "e");
		expect(again.lookup(tokens[1]!)).toBeUndefined();
		expect(again.lookup(tokens[2]!)).toBe("c");
		expect(again.size()).toBe(3);
		await again.flush();
	});
});
