import { mkdtemp, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJsonStore } from "@bambao/plugin-sdk";
import { describe, expect, it } from "vitest";

describe("createJsonStore", () => {
	it("sets aside a zero-filled file and starts from the fallback", async () => {
		const dir = await mkdtemp(join(tmpdir(), "jstore-"));
		const path = join(dir, "flows.json");
		await writeFile(path, Buffer.alloc(31));
		const store = createJsonStore(path, () => ({ flows: [] as string[] }));
		expect(await store.read()).toEqual({ flows: [] });
		expect((await readdir(dir)).some((f) => f.startsWith("flows.json.corrupt-"))).toBe(true);
		await store.update((s) => ({ flows: [...s.flows, "a"] }));
		expect(await store.read()).toEqual({ flows: ["a"] });
	});
});
