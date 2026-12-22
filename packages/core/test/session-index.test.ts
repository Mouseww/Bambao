import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type IndexEntry, SessionIndex } from "../src/agent/session-index.ts";

const entry = (id: string): IndexEntry => ({ id, runtime: "claude-code", nativeId: id, cwd: "/w", created: "2026-01-01", modified: "2026-01-01", messageCount: 0, firstMessage: "" });

describe("SessionIndex writes", () => {
	let dir = "";
	const file = (): string => join(dir, "sessions", "index.json");
	const stored = async (): Promise<string[]> => (JSON.parse(await readFile(file(), "utf8")) as { sessions: IndexEntry[] }).sessions.map((e) => e.id);

	beforeEach(async () => {
		dir = await mkdtemp(join(tmpdir(), "bambao-index-"));
	});
	afterEach(async () => {
		vi.restoreAllMocks();
		await rm(dir, { recursive: true, force: true });
	});

	it("serialises a burst of changes once, not once per change", async () => {
		const index = new SessionIndex(file());
		const stringify = vi.spyOn(JSON, "stringify");
		for (let i = 0; i < 500; i++) index.upsert(entry(`s${i}`));
		await index.flush();
		expect(stringify).toHaveBeenCalledTimes(1);
		expect(await stored()).toHaveLength(500);
	});

	it("writes a change made while the previous write is running", async () => {
		const index = new SessionIndex(file());
		index.upsert(entry("a"));
		await Promise.resolve();
		await Promise.resolve();
		index.upsert(entry("b"));
		await index.flush();
		expect(await stored()).toEqual(["a", "b"]);
	});

	it("persists patches and deletes", async () => {
		const index = new SessionIndex(file());
		index.upsert(entry("a"));
		index.upsert(entry("b"));
		index.patch("b", { name: "renamed" });
		index.delete("a");
		await index.flush();
		const again = new SessionIndex(file());
		await again.load();
		expect(again.list()).toEqual([{ ...entry("b"), name: "renamed" }]);
	});
});
