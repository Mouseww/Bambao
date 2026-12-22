import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UnreadStore } from "../src/unread.ts";

let dir: string;
let file: string;

beforeEach(async () => {
	dir = await mkdtemp(join(tmpdir(), "bambao-unread-"));
	file = join(dir, "unread.json");
});

afterEach(async () => {
	await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

describe("unread marks", () => {
	it("answers at once and survives a restart", async () => {
		const store = new UnreadStore(file);
		await store.load();
		expect(store.set("a", "done")).toBe(true);
		expect(store.set("b", "error")).toBe(true);
		expect(store.get("a")).toBe("done");
		expect(store.set("a", "done")).toBe(false);
		expect(store.set("a", null)).toBe(true);
		expect(store.set("a", null)).toBe(false);

		await vi.waitFor(async () => expect(JSON.parse(await readFile(file, "utf8"))).toEqual({ b: "error" }));
		const reopened = new UnreadStore(file);
		await reopened.load();
		expect(reopened.ids()).toEqual(["b"]);
		expect(reopened.get("b")).toBe("error");
	});
});
