import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { cleanBot, createGroupsStore, joinParts, titleOf } from "../src/store.ts";

const dirs: string[] = [];
const tmp = () => {
	const d = mkdtempSync(join(tmpdir(), "groups-standalone-"));
	dirs.push(d);
	return d;
};
afterEach(() => {
	for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("persona in three parts", () => {
	it("joins the parts into persona and keeps them", () => {
		const b = cleanBot({ name: "写手", intro: "", persona: "ignored", parts: { rules: " 不编造 ", duty: "写文案", task: "" } }, undefined, 1);
		expect(b.parts).toEqual({ rules: "不编造", duty: "写文案" });
		expect(b.persona).toBe("不编造\n\n写文案");
	});

	it("keeps old parts when none are sent and drops them on null", () => {
		const first = cleanBot({ name: "写手", parts: { duty: "写文案" } }, undefined, 1);
		expect(cleanBot({ name: "写手", persona: "x" }, first, 2).parts).toEqual({ duty: "写文案" });
		const cleared = cleanBot({ name: "写手", persona: "plain", parts: null }, first, 3);
		expect(cleared.parts).toBeUndefined();
		expect(cleared.persona).toBe("plain");
	});

	it("joinParts skips empty parts", () => {
		expect(joinParts({ duty: "a", task: "b" })).toBe("a\n\nb");
	});
});

describe("shape and trial", () => {
	it("accepts only known shapes and keeps the old one when absent", () => {
		const b = cleanBot({ name: "写手", shape: "star" }, undefined, 1);
		expect(b.shape).toBe("star");
		expect(cleanBot({ name: "写手" }, b, 2).shape).toBe("star");
		expect(cleanBot({ name: "写手", shape: "cube" }, undefined, 1).shape).toBeUndefined();
	});

	it("marks a trial bot and clears it when sent false", () => {
		const t = cleanBot({ name: "试聊", trial: true }, undefined, 1);
		expect(t.trial).toBe(true);
		expect(cleanBot({ name: "试聊", trial: false }, t, 2).trial).toBeUndefined();
	});

	it("purges trial bots and their chats at start", async () => {
		const store = createGroupsStore(tmp());
		const t = await store.saveBot({ name: "试聊账单", intro: "", persona: "p", trial: true });
		const g = await store.directGroup(t.id);
		expect(g).toMatchObject({ network: false, mcp: false, access: "readonly" });
		await store.purgeTrials();
		expect((await store.bots()).some((b) => b.id === t.id)).toBe(false);
		expect(await store.group(g.id)).toBeUndefined();
	});
});

describe("several private chats with one member", () => {
	it("starts another on demand and reuses the newest otherwise", async () => {
		const store = createGroupsStore(tmp());
		const [first] = await store.bots();
		const id = first?.id as string;
		const a = await store.directGroup(id);
		const b = await store.directGroup(id, true);
		expect(b.id).not.toBe(a.id);
		expect((await store.directGroup(id)).id).toBe(b.id);
	});

	it("titles a chat from its first user message only", async () => {
		const store = createGroupsStore(tmp());
		const [first] = await store.bots();
		const g = await store.directGroup(first?.id as string);
		await store.append(g.id, { from: { kind: "user" }, text: "帮我给咖啡机写一篇种草笔记，受众是年轻人，语气轻松" });
		await store.append(g.id, { from: { kind: "user" }, text: "第二句不应成为标题" });
		expect((await store.group(g.id))?.title).toBe(titleOf("帮我给咖啡机写一篇种草笔记，受众是年轻人，语气轻松"));
		expect((await store.group(g.id))?.title?.endsWith("...")).toBe(true);
	});
});
