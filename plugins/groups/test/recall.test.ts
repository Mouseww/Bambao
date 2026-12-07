import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { recallRefusal } from "../src/recall.ts";
import { createGroupsStore } from "../src/store.ts";
import type { GroupMessage } from "../src/types.ts";

const dirs: string[] = [];
afterEach(() => {
	for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const m = (seq: number, extra: Partial<GroupMessage> = {}): GroupMessage => ({ id: `m${seq}`, seq, at: seq, from: { kind: "user" }, text: `t${seq}`, ...extra });

describe("recalling a message", () => {
	it("refuses system lines, cards, missing messages and messages with thread replies", () => {
		const list = [m(1), m(2, { from: { kind: "system" } }), m(3, { taskId: "t" }), m(4), m(5, { threadRoot: 4 })];
		expect(recallRefusal(list, 1)).toBeNull();
		expect(recallRefusal(list, 2)).toMatch(/系统/);
		expect(recallRefusal(list, 3)).toMatch(/卡片/);
		expect(recallRefusal(list, 4)).toMatch(/话题/);
		expect(recallRefusal(list, 5)).toBeNull();
		expect(recallRefusal(list, 99)).toMatch(/找不到/);
	});

	it("removes exactly that message from the recent file and keeps numbering", async () => {
		const dir = mkdtempSync(join(tmpdir(), "groups-recall-"));
		dirs.push(dir);
		const store = createGroupsStore(dir);
		const g = await store.createGroup({ name: "g" });
		const a = await store.append(g.id, { from: { kind: "user" }, text: "a" });
		const b = await store.append(g.id, { from: { kind: "user" }, text: "b" });
		expect(await store.removeMessage(g.id, a.seq)).toBe(true);
		expect(await store.removeMessage(g.id, a.seq)).toBe(false);
		expect((await store.messages(g.id)).map((x) => x.text)).toEqual(["b"]);
		const c = await store.append(g.id, { from: { kind: "user" }, text: "c" });
		expect(c.seq).toBe(b.seq + 1);
	});
});
