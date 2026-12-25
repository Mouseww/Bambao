import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { AgentRunOptions, AgentRunResult } from "@bambao/plugin-sdk";
import { createRooms, type RoomDeps } from "../src/room.ts";
import { DEV_PRESETS } from "../src/presets.ts";
import { cleanBot, createGroupsStore, effectiveAccess, hops, InputError, validId } from "../src/store.ts";
import { cleanReply, extendQueue, groupSection, handoffs, isPass, parseMentions, parseRelevance, planRound, transcript, turnPrompt } from "../src/turns.ts";
import { MAX_MESSAGES, type Bot, type GroupMessage } from "../src/types.ts";

const dirs: string[] = [];
const tmp = () => {
	const d = mkdtempSync(join(tmpdir(), "groups-"));
	dirs.push(d);
	return d;
};
afterEach(() => {
	for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const bot = (id: string, name: string): Bot => ({ id, name, intro: `${name} intro`, persona: `${name} persona`, createdAt: 0 });
const host = bot("h", "主持人");
const writer = bot("w", "写手");
const writerPro = bot("wp", "写手Pro");
const critic = bot("c", "评审");
const bots = [host, writer, writerPro, critic];
const msg = (seq: number, from: GroupMessage["from"], text: string): GroupMessage => ({ id: `m${seq}`, seq, at: seq, from, text });

describe("parseMentions", () => {
	it("finds bots in the order they are mentioned, once each", () => {
		expect(parseMentions("@评审 看看，然后 @写手 改一下，@评审 再看", bots)).toEqual(["c", "w"]);
	});
	it("prefers the longer name when one name starts with another", () => {
		expect(parseMentions("@写手Pro 来写", bots)).toEqual(["wp"]);
		expect(parseMentions("@写手pro 和 @写手", bots)).toEqual(["wp", "w"]);
	});
	it("treats @所有人 / @all as everyone", () => {
		expect(parseMentions("@所有人 说说看", bots)).toBe("all");
		expect(parseMentions("hi @ALL", bots)).toBe("all");
		expect(parseMentions("@allison", [bot("a", "allison")])).toEqual(["a"]);
	});
	it("ignores text without @", () => {
		expect(parseMentions("写手你好", bots)).toEqual([]);
	});
});

describe("planRound", () => {
	const group = { members: ["h", "w", "c"], mode: "host" as const };
	it("lets the host answer when nobody is mentioned", () => {
		expect(planRound(group, "写个标题", bots)).toEqual(["h"]);
	});
	it("asks every member in order in round-table mode", () => {
		expect(planRound({ ...group, mode: "all" }, "怎么看", bots)).toEqual(["h", "w", "c"]);
	});
	it("follows mentions, but only of members", () => {
		expect(planRound(group, "@评审 @写手Pro", bots)).toEqual(["c"]);
		expect(planRound(group, "@所有人", bots)).toEqual(["h", "w", "c"]);
	});
	it("returns nobody for an empty group", () => {
		expect(planRound({ members: [], mode: "host" }, "hi", bots)).toEqual([]);
	});
});

describe("mentions in code and quotes", () => {
	const fence = String.fromCharCode(96).repeat(3);
	it("ignores @ inside fenced code, inline code and quote lines", () => {
		expect(parseMentions(`${fence}\n@写手\n${fence}\n没点名`, bots)).toEqual([]);
		expect(parseMentions("用 `@写手` 点名", bots)).toEqual([]);
		expect(parseMentions("> @写手 说过\n正文", bots)).toEqual([]);
		expect(parseMentions("> @写手 说过\n@评审 看看", bots)).toEqual(["c"]);
		expect(parseMentions(`${fence}\n@所有人`, bots)).toEqual([]);
	});
});

describe("hand-offs and replies", () => {
	const group = { members: ["h", "w", "c"] };
	it("hands on to mentioned members, never to the speaker", () => {
		expect(handoffs("@写手 请起草，@主持人 我先不说", "h", group, bots)).toEqual(["w"]);
		expect(handoffs("@所有人", "w", group, bots)).toEqual(["h", "c"]);
	});
	it("extends the queue without duplicates", () => {
		expect(extendQueue(["c"], ["w", "c", "w"])).toEqual(["c", "w"]);
	});
	it("recognises a pass", () => {
		for (const t of ["[PASS]", " pass ", "[pass]。", ""]) expect(isPass(t)).toBe(true);
		expect(isPass("I pass on this one, but...")).toBe(false);
	});
	it("strips the bot's own name from the start of a reply", () => {
		expect(cleanReply("写手：正文", "写手")).toBe("正文");
		expect(cleanReply("**写手**: 正文", "写手")).toBe("正文");
		expect(cleanReply("评审说得对", "写手")).toBe("评审说得对");
	});
});

describe("prompts", () => {
	const messages = [msg(1, { kind: "user" }, "写首诗"), msg(2, { kind: "bot", botId: "w" }, "春眠不觉晓"), msg(3, { kind: "bot", botId: "c" }, "抄的")];
	it("labels speakers and calls the reader 你", () => {
		const t = transcript(messages, bots, "w");
		expect(t).toContain("用户: 写首诗");
		expect(t).toContain("你: 春眠不觉晓");
		expect(t).toContain("评审: 抄的");
	});
	it("leaves the bot's own lines out of its turn prompt and says who called", () => {
		const p = turnPrompt({ group: { name: "诗社", mode: "host", members: ["h", "w"] }, bot: writer, fresh: messages, bots, calledBy: "评审" });
		expect(p).not.toContain("春眠不觉晓");
		expect(p).toContain("评审 点名让你回答");
		expect(p).toContain("[PASS]");
	});
	it("describes the room: persona, other members, shared folder", () => {
		const s = groupSection({ group: { name: "诗社", topic: "写诗", members: ["h", "w"] }, bot: writer, bots, roomDir: "/rooms/x" });
		expect(s).toContain("写手 persona");
		expect(s).toContain("主持人：主持人 intro");
		expect(s).not.toContain("评审：");
		expect(s).toContain("/rooms/x");
	});
});

describe("store", () => {
	it("seeds the presets once and keeps the user's deletions", async () => {
		const s = createGroupsStore(tmp());
		const first = await s.bots();
		expect(first.length).toBeGreaterThanOrEqual(4);
		await s.removeBot(first[0]?.id as string);
		expect((await s.bots()).length).toBe(first.length - 1);
	});
	it("creates a group from a template with its preset members", async () => {
		const s = createGroupsStore(tmp());
		const g = await s.createGroup({ template: "writing" });
		const all = await s.bots();
		expect(g.name).toBe("写作工作室");
		expect(g.members.map((id) => all.find((b) => b.id === id)?.preset)).toEqual(["host", "writer", "critic"]);
		expect(g.access).toBe("readonly");
	});
	it("numbers messages and keeps counting after a clear", async () => {
		const s = createGroupsStore(tmp());
		const g = await s.createGroup({ name: "x" });
		await s.append(g.id, { from: { kind: "user" }, text: "a" });
		const b = await s.append(g.id, { from: { kind: "user" }, text: "b" });
		expect(b.seq).toBe(2);
		await s.clearMessages(g.id);
		expect(await s.messages(g.id)).toEqual([]);
		expect((await s.append(g.id, { from: { kind: "user" }, text: "c" })).seq).toBe(3);
	});
	it("keeps old messages in an archive instead of dropping them, and migrates the legacy file", async () => {
		const dir = tmp();
		const s = createGroupsStore(dir);
		const g = await s.createGroup({ name: "x" });
		await s.messages(g.id);
		const seeded = Array.from({ length: MAX_MESSAGES }, (_, i) => ({ id: `s${i}`, seq: i + 1, at: i, from: { kind: "user" }, text: `m${i}` }));
		writeFileSync(join(dir, "messages", `${g.id}.jsonl`), seeded.map((m) => JSON.stringify(m)).join("\n") + "\n");
		const reopened = createGroupsStore(dir);
		for (let i = 0; i < 5; i++) await reopened.append(g.id, { from: { kind: "user" }, text: `n${i}` });
		const recent = await reopened.messages(g.id);
		expect(recent.length).toBeLessThanOrEqual(MAX_MESSAGES);
		const all = await reopened.allMessages(g.id);
		expect(all.length).toBe(MAX_MESSAGES + 5);
		expect(all.map((m) => m.seq)).toEqual(all.map((_, i) => i + 1));
		// A fresh store over the same folder reads the same thing back.
		const again = createGroupsStore(dir);
		expect((await again.messages(g.id)).at(-1)?.seq).toBe(MAX_MESSAGES + 5);
		expect((await again.append(g.id, { from: { kind: "user" }, text: "next" })).seq).toBe(MAX_MESSAGES + 6);
		await again.clearMessages(g.id);
		expect(await again.allMessages(g.id)).toEqual([]);
	}, 60_000);
	it("migrates a legacy messages/<id>.json", async () => {
		const dir = tmp();
		mkdirSync(join(dir, "messages"), { recursive: true });
		writeFileSync(join(dir, "messages", "old.json"), JSON.stringify({ list: [{ id: "a", seq: 7, at: 1, from: { kind: "user" }, text: "hi" }], last: 9 }));
		const s = createGroupsStore(dir);
		expect((await s.messages("old")).map((m) => m.text)).toEqual(["hi"]);
		expect((await s.append("old", { from: { kind: "user" }, text: "x" })).seq).toBe(10);
	});
	it("removing a bot takes it out of every group", async () => {
		const s = createGroupsStore(tmp());
		const g = await s.createGroup({ template: "writing" });
		await s.removeBot(g.members[1] as string);
		expect((await s.group(g.id))?.members.length).toBe(2);
	});
	it("refuses duplicate names, unnamed bots and unsafe ids", async () => {
		const s = createGroupsStore(tmp());
		await expect(s.saveBot({ name: "主持人" })).rejects.toBeInstanceOf(InputError);
		expect(() => cleanBot({ name: " @ " }, undefined, 0)).toThrow(InputError);
		expect(cleanBot({ name: "小 明@", avatar: "" }, undefined, 0)).toMatchObject({ name: "小明" });
		expect(() => validId("../x")).toThrow(InputError);
		expect(hops(99)).toBe(20);
		expect(hops("x")).toBe(12);
	});
	it("adds the development roles once to members seeded before they existed, never restoring deleted ones", async () => {
		const dir = tmp();
		writeFileSync(join(dir, "bots.json"), JSON.stringify({ seeded: true, list: [bot("h", "主持人")] }));
		const s = createGroupsStore(dir);
		const added = await s.bots();
		const dev = added.filter((b) => b.access);
		expect(dev.map((b) => b.preset)).toEqual(["architect", "frontend", "backend", "tester", "reviewer", "devops", "pm"]);
		await s.removeBot(added.find((b) => b.preset === "tester")?.id as string);
		expect((await createGroupsStore(dir).bots()).some((b) => b.preset === "tester")).toBe(false);
		const fresh = await createGroupsStore(tmp()).bots();
		expect(fresh.filter((b) => DEV_PRESETS.some((p) => p.id === b.preset)).length).toBe(DEV_PRESETS.length);
	});
	it("lets a member use no more than its own access or its group's, and starts a private chat at the member's level", async () => {
		expect(effectiveAccess("full", "edits")).toBe("edits");
		expect(effectiveAccess("readonly", "full")).toBe("readonly");
		expect(effectiveAccess("full", undefined)).toBe("full");
		expect(effectiveAccess("readonly", undefined)).toBe("readonly");
		const s = createGroupsStore(tmp());
		const host = (await s.bots()).find((b) => b.preset === "host") as Bot;
		const editor = await s.saveBot({ name: "编辑", access: "edits" });
		expect((await s.directGroup(editor.id)).access).toBe("edits");
		expect((await s.directGroup(host.id)).access).toBe("readonly");
		expect((await s.saveBot({ id: editor.id, name: "编辑", access: null })).access).toBeUndefined();
	});
	it("creates a development group with full access, and a market member never brings permissions with it", async () => {
		const s = createGroupsStore(tmp());
		const g = await s.createGroup({ template: "dev" });
		const all = await s.bots();
		expect(g.access).toBe("full");
		expect(g.members.map((id) => all.find((b) => b.id === id)?.preset)).toEqual(["host", "architect", "frontend", "backend", "tester", "reviewer"]);
		const saved = await s.saveBot({ name: "外来", access: "full", market: { id: "01234567-89ab-cdef-0123-456789abcdef", version: 1 } });
		expect(saved.access).toBeUndefined();
		// Once it is in the library, the user decides.
		expect((await s.saveBot({ ...saved, access: "edits" })).access).toBe("edits");
	});
});

/** A room over a real store, with scripted bot replies instead of the agent. */
function harness(replies: Record<string, (o: AgentRunOptions, n: number) => Partial<AgentRunResult> | Promise<Partial<AgentRunResult>>>) {
	const store = createGroupsStore(tmp());
	const runs: AgentRunOptions[] = [];
	const registered: string[] = [];
	let sessions = 0;
	const deps: RoomDeps = {
		group: (id) => store.group(id),
		updateGroup: (id, fn) => store.updateGroup(id, fn),
		bots: () => store.bots(),
		messages: (id) => store.messages(id),
		append: (id, m) => store.append(id, m),
		roomDir: (id) => store.roomDir(id),
		sessionExists: async () => true,
		register: (sid) => registered.push(sid),
		changed: () => {},
		log: () => {},
		now: () => 0,
		async run(o) {
			runs.push(o);
			const sid = o.sessionId ?? `s${++sessions}`;
			o.onStart?.(sid);
			const name = o.name?.split(" · ")[1] ?? "";
			const r = await (replies[name]?.(o, runs.length) ?? { text: "[PASS]" });
			return { sessionId: sid, status: "success", access: o.access, text: "", ...r };
		},
	};
	const rated: AgentRunOptions[] = [];
	return { store, runs, registered, rated, rooms: createRooms(deps), withRater: (text: (n: number) => string) => createRooms({ ...deps, rate: async (o) => { rated.push(o); return { sessionId: "r", status: "success", access: o.access, text: text(rated.length) }; } }) };
}

describe("topic relevance", () => {
	it("parses scores by member name, clamps them and keeps old ones for members left out", () => {
		expect(parseRelevance('好的 {"写手": 12, "@评审": "3", "路人": 9}', [writer, critic], {})).toEqual({ w: 10, c: 3 });
		expect(parseRelevance('{"写手": 8}', [writer, critic], { c: 1 })).toEqual({ w: 8, c: 1 });
		expect(parseRelevance("没有 JSON", [writer], {})).toBeUndefined();
		expect(parseRelevance('{"路人": 3}', [writer], {})).toBeUndefined();
	});
	it("tells the bot how eager to be", () => {
		const base = { group: { name: "g", mode: "host" as const, members: ["h", "w"] }, bot: writer, fresh: [msg(1, { kind: "user" }, "hi")], bots };
		expect(turnPrompt({ ...base, relevance: 9 })).toContain("高度相关");
		expect(turnPrompt({ ...base, relevance: 1 })).toContain("相关度很低");
		expect(turnPrompt({ ...base, relevance: 1, calledBy: "用户" })).toContain("被点名了");
		expect(turnPrompt(base)).not.toContain("相关度");
	});
});

describe("rooms", () => {
	it("runs the host, then whoever it hands on to, and records sessions", async () => {
		let hostTurns = 0;
		const h = harness({ 主持人: () => (++hostTurns === 1 ? { text: "@写手 写个标题" } : { text: "[PASS]" }), 写手: () => ({ text: "写手：春天来了" }) });
		const g = await h.store.createGroup({ template: "writing" });
		await h.rooms.send(g.id, "帮我写个标题");
		await h.rooms.idle(g.id);
		const msgs = await h.store.messages(g.id);
		expect(msgs.map((m) => m.text)).toEqual(["帮我写个标题", "@写手 写个标题", "春天来了"]);
		expect(h.runs[1]?.prompt).toContain("主持人 点名让你回答");
		const after = await h.store.group(g.id);
		expect(Object.keys(after?.sessions ?? {}).length).toBe(2);
		expect(h.registered.length).toBe(3);
		expect(h.rooms.running(g.id)).toBeNull();
	});

	it("continues a bot's own session and shows it only what is new", async () => {
		const h = harness({ 主持人: () => ({ text: "好的" }) });
		const g = await h.store.createGroup({ template: "writing" });
		await h.rooms.send(g.id, "第一句");
		await h.rooms.idle(g.id);
		await h.rooms.send(g.id, "第二句");
		await h.rooms.idle(g.id);
		expect(h.runs[1]?.sessionId).toBe(h.runs[0] && "s1");
		expect(h.runs[1]?.prompt).toContain("第二句");
		expect(h.runs[1]?.prompt).not.toContain("第一句");
	});

	it("host mode: the host gets the floor back after a member answers, and a PASS ends it", async () => {
		const hostCalls: number[] = [];
		const h = harness({
			主持人: (_o, n) => {
				hostCalls.push(n);
				return hostCalls.length === 1 ? { text: "@写手 写一段" } : { text: "[PASS]" };
			},
			写手: () => ({ text: "写好了" }),
		});
		const g = await h.store.createGroup({ template: "writing" });
		await h.rooms.send(g.id, "来个故事");
		await h.rooms.idle(g.id);
		expect(h.runs.map((r) => r.name?.split(" · ")[1])).toEqual(["主持人", "写手", "主持人"]);
	});
	it("round table is event-driven: members react to what others said, and the quiet ones do not, and nobody loops on passes", async () => {
		const calls: Record<string, number> = {};
		const say = (name: string, first: string) => () => ((calls[name] = (calls[name] ?? 0) + 1) === 1 ? { text: first } : { text: "[PASS]" });
		const h = harness({ 主持人: say("主持人", "观点A"), 写手: say("写手", "观点B"), 评审: say("评审", "观点C") });
		const g = await h.store.createGroup({ template: "writing", mode: "all" });
		const ids = (await h.store.groups())[0]!.members;
		await h.store.updateGroup(g.id, (x) => ({ ...x, relevance: { [ids[0]!]: 9, [ids[1]!]: 9, [ids[2]!]: 5 } }));
		await h.rooms.send(g.id, "讨论一下");
		await h.rooms.idle(g.id);
		const names = h.runs.map((r) => r.name?.split(" · ")[1]);
		expect(names.slice(0, 3).sort()).toEqual(["主持人", "写手", "评审"].sort());
		expect(names.filter((n) => n === "评审").length).toBe(2);
		expect(names.length).toBe(6);
		const again = h.runs.slice(3).find((r) => r.name?.includes("主持人"));
		expect(again?.prompt).toContain("观点B");
	});
	it("round table: a bot can speak again when something new arrives while it was talking", async () => {
		let n = 0;
		const h = harness({
			主持人: async () => {
				await new Promise((r) => setTimeout(r, 60));
				return ++n === 1 ? { text: "慢的想法" } : { text: "[PASS]" };
			},
			写手: async () => {
				await new Promise((r) => setTimeout(r, 10));
				return { text: "快的想法" };
			},
		});
		const g = await h.store.createGroup({ name: "两人", members: (await h.store.bots()).slice(0, 2).map((b) => b.id), mode: "all" });
		const ids = (await h.store.groups())[0]!.members;
		await h.store.updateGroup(g.id, (x) => ({ ...x, relevance: { [ids[0]!]: 9, [ids[1]!]: 9 }, maxHops: 6 }));
		await h.rooms.send(g.id, "开始");
		await h.rooms.idle(g.id);
		const hostRuns = h.runs.filter((r) => r.name?.includes("主持人"));
		expect(hostRuns.length).toBeGreaterThanOrEqual(2);
		expect(hostRuns[1]?.prompt).toContain("快的想法");
	});
	it("a pass does not use up the round's hops", async () => {
		const h = harness({ 主持人: () => ({ text: "我先说" }), 写手: () => ({ text: "[PASS]" }), 评审: () => ({ text: "[PASS]" }) });
		const g = await h.store.createGroup({ template: "writing", mode: "all" });
		await h.store.updateGroup(g.id, (x) => ({ ...x, maxHops: 2, concurrency: 1 }));
		await h.rooms.send(g.id, "讨论");
		await h.rooms.idle(g.id);
		expect(h.runs.slice(0, 3).map((r) => r.name?.split(" · ")[1])).toEqual(["主持人", "写手", "评审"]);
		expect((await h.store.messages(g.id)).some((m) => m.from.kind === "system")).toBe(false);
	});
	it("passes a bot's thinking effort to its run, and cleanBot keeps only known levels", async () => {
		const h = harness({ 主持人: () => ({ text: "好" }) });
		const g = await h.store.createGroup({ template: "writing" });
		const first = (await h.store.bots()).find((b) => b.id === g.members[0]);
		await h.store.saveBot({ ...first, thinking: "high" });
		await h.rooms.send(g.id, "来");
		await h.rooms.idle(g.id);
		expect(h.runs[0]?.thinking).toBe("high");
		expect(cleanBot({ name: "x", thinking: "bogus" }, undefined, 0).thinking).toBeUndefined();
		const link = { id: "0a959a58-0000-4000-8000-000000000001", version: 2, mine: true };
		const linked = cleanBot({ name: "x", market: link }, undefined, 0);
		expect(linked.market).toEqual(link);
		// An edit that says nothing keeps the link; null cuts it; a malformed one is dropped.
		expect(cleanBot({ name: "x" }, linked, 1).market).toEqual(link);
		expect(cleanBot({ name: "x", market: null }, linked, 1).market).toBeUndefined();
		expect(cleanBot({ name: "x", market: { id: "no", version: 1 } }, undefined, 0).market).toBeUndefined();
		expect(cleanBot({ name: "x", market: { id: link.id, version: 0 } }, undefined, 0).market).toBeUndefined();
		expect(cleanBot({ name: "x", thinking: "low" }, undefined, 0).thinking).toBe("low");
	});
	it("a failed bookkeeping write does not lose the reply or its hand-off", async () => {
		const h = harness({ 主持人: () => ({ text: "@写手 你来" }), 写手: () => ({ text: "来了" }) });
		const g = await h.store.createGroup({ template: "writing" });
		const real = h.store.updateGroup.bind(h.store);
		let failed = 0;
		h.store.updateGroup = async (id, fn) => {
			if (failed++ === 0) throw new Error("EPERM");
			return real(id, fn);
		};
		await h.rooms.send(g.id, "开始");
		await h.rooms.idle(g.id);
		expect(h.runs.map((r) => r.name?.split(" · ")[1])).toContain("写手");
	});
	it("host mode: very relevant members chime in once after the host; the user's own pick suppresses it", async () => {
		const h = harness({ 主持人: () => ({ text: "我来开个头" }), 写手: () => ({ text: "补充一句" }), 评审: () => ({ text: "不该来" }) });
		const g = await h.store.createGroup({ template: "writing" });
		const ids = (await h.store.groups())[0]!.members;
		await h.store.updateGroup(g.id, (x) => ({ ...x, relevance: { [ids[0]!]: 9, [ids[1]!]: 10, [ids[2]!]: 4 } }));
		await h.rooms.send(g.id, "聊聊开头");
		await h.rooms.idle(g.id);
		const names = h.runs.map((r) => r.name?.split(" · ")[1]);
		expect(names.filter((n) => n === "写手").length).toBe(1);
		expect(names).not.toContain("评审");
		const before = h.runs.length;
		await h.rooms.send(g.id, "@主持人 你定");
		await h.rooms.idle(g.id);
		expect(h.runs.slice(before).map((r) => r.name?.split(" · ")[1])).not.toContain("写手");
	});
	it("host mode: the host is asked to wrap up for every member who answered", async () => {
		let hostN = 0;
		const h = harness({
			主持人: () => (++hostN === 1 ? { text: "@写手 @评审 各来一段" } : { text: "汇总完毕" }),
			写手: () => ({ text: "稿子" }),
			评审: () => ({ text: "意见" }),
		});
		const g = await h.store.createGroup({ template: "writing" });
		await h.rooms.send(g.id, "来个故事");
		await h.rooms.idle(g.id);
		const last = h.runs.at(-1);
		expect(last?.name).toContain("主持人");
		expect(last?.prompt).toContain("写手、评审 已经回答完了，请你收尾");
	});
	it("the host rates everyone before the first round and again after it; a low-relevance member is still asked, but told to stay quiet unless it has something", async () => {
		const h = harness({ 主持人: () => ({ text: "我说" }), 写手: () => ({ text: "我也说" }), 评审: () => ({ text: "不该说" }) });
		const g = await h.store.createGroup({ template: "writing", mode: "all" });
		const rooms = h.withRater((n) => (n === 1 ? '{"主持人": 9, "写手": 8, "评审": 1}' : '{"主持人": 9, "写手": 8, "评审": 2}'));
		await rooms.send(g.id, "写首诗");
		await rooms.idle(g.id);
		expect(h.rated.length).toBe(2);
		expect(h.rated[0]?.prompt).toContain("0-10");
		const critic = h.runs.find((r) => r.name?.includes("评审"));
		expect(critic).toBeDefined();
		expect(critic?.prompt).toContain("相关度很低");
		expect(h.runs[0]?.prompt).toContain("高度相关");
		const saved = (await h.store.groups())[0]!;
		expect(Object.values(saved.relevance ?? {}).sort()).toEqual([2, 8, 9]);
		await rooms.send(g.id, "@评审 你呢");
		await rooms.idle(g.id);
		expect(h.rated.length).toBe(3);
		expect(h.runs.map((r) => r.name?.split(" · ")[1])).toContain("评审");
	});
	it("opens network tools for a read-only group and MCP only when asked", async () => {
		const h = harness({ 主持人: () => ({ text: "好" }) });
		const g = await h.store.createGroup({ template: "writing" });
		await h.rooms.send(g.id, "查一下");
		await h.rooms.idle(g.id);
		expect(h.runs[0]?.allowTools).toContain("web_search");
		expect(h.runs[0]?.allowTools).not.toContain("mcp__*");
	});
	it("stops bots that keep handing work to each other", async () => {
		const h = harness({ 主持人: () => ({ text: "@写手 你来" }), 写手: () => ({ text: "@主持人 你来" }) });
		const g = await h.store.createGroup({ template: "writing" });
		await h.store.updateGroup(g.id, (x) => ({ ...x, maxHops: 3 }));
		await h.rooms.send(g.id, "开始");
		await h.rooms.idle(g.id);
		expect(h.runs.length).toBe(3);
		const last = (await h.store.messages(g.id)).at(-1);
		expect(last?.from.kind).toBe("system");
	});

	it("hides passes, reports errors and refused calls", async () => {
		const h = harness({
			主持人: () => ({ text: "[PASS]" }),
			写手: () => ({ status: "error", error: "no key" }),
			评审: () => ({ text: "看过了", blocked: [{ tool: "write", reason: "readonly" }] }),
		});
		const g = await h.store.createGroup({ template: "roundtable" });
		await h.store.updateGroup(g.id, (x) => ({ ...x, concurrency: 1 }));
		await h.rooms.send(g.id, "大家说说");
		await h.rooms.idle(g.id);
		const msgs = await h.store.messages(g.id);
		expect(msgs.some((m) => m.text === "[PASS]")).toBe(false);
		expect(msgs.find((m) => m.status === "error")?.text).toContain("no key");
		expect(msgs.some((m) => m.from.kind === "system" && m.text.includes("write"))).toBe(true);
		expect(msgs.some((m) => m.text === "看过了")).toBe(true);
	});

	it("runs bots called together at the same time when concurrency allows", async () => {
		let active = 0;
		let peak = 0;
		const slow = (text: string) => async () => {
			active++;
			peak = Math.max(peak, active);
			await new Promise((r) => setTimeout(r, 150));
			active--;
			return { text };
		};
		const h = harness({ 主持人: slow("[PASS]"), 写手: slow("稿子"), 评审: slow("意见") });
		const g = await h.store.createGroup({ template: "writing" });
		await h.store.updateGroup(g.id, (x) => ({ ...x, concurrency: 3 }));
		await h.rooms.send(g.id, "@所有人 都说说");
		await new Promise((r) => setTimeout(r, 80));
		expect(h.rooms.running(g.id)?.active.length).toBe(3);
		await h.rooms.idle(g.id);
		expect(peak).toBe(3);
		expect((await h.store.messages(g.id)).filter((m) => m.from.kind === "bot").map((m) => m.text).sort()).toEqual(["意见", "稿子"]);
	});

	it("stays one at a time when concurrency is 1", async () => {
		let active = 0;
		let peak = 0;
		const slow = (text: string) => async () => {
			active++;
			peak = Math.max(peak, active);
			await new Promise((r) => setTimeout(r, 10));
			active--;
			return { text };
		};
		const h = harness({ 主持人: slow("[PASS]"), 写手: slow("稿子"), 评审: slow("意见") });
		const g = await h.store.createGroup({ template: "writing" });
		await h.store.updateGroup(g.id, (x) => ({ ...x, concurrency: 1 }));
		await h.rooms.send(g.id, "@所有人 都说说");
		await h.rooms.idle(g.id);
		expect(peak).toBe(1);
	});

	it("stop aborts the current turn and drops queued rounds", async () => {
		let release: () => void = () => {};
		const h = harness({
			主持人: (o) =>
				new Promise((resolve) => {
					release = () => resolve({ status: "aborted", text: "" });
					o.signal?.addEventListener("abort", () => release());
				}),
		});
		const g = await h.store.createGroup({ template: "writing" });
		await h.rooms.send(g.id, "一");
		await h.rooms.send(g.id, "二");
		await new Promise((r) => setTimeout(r, 20));
		expect(h.rooms.running(g.id)?.botId).toBe(g.members[0]);
		expect(h.rooms.stop(g.id)).toBe(true);
		await h.rooms.idle(g.id);
		expect(h.runs.length).toBe(1);
		expect((await h.store.messages(g.id)).map((m) => m.text)).toEqual(["一", "二"]);
	});

	it("records who the user addressed and lets a thrown run become a system note", async () => {
		const h = harness({
			评审: () => {
				throw new Error("busy");
			},
		});
		const g = await h.store.createGroup({ template: "writing" });
		const m = await h.rooms.send(g.id, "@评审 看一下");
		await h.rooms.idle(g.id);
		expect(m.mentions?.length).toBe(1);
		const last = (await h.store.messages(g.id)).at(-1);
		expect(last?.from.kind).toBe("system");
		expect(last?.text).toContain("busy");
	});

	it("drops the reply of a bot whose group was deleted mid-turn", async () => {
		let removeNow: () => Promise<unknown> = async () => {};
		const h = harness({
			主持人: async () => {
				await removeNow();
				return { text: "太晚了" };
			},
		});
		const g = await h.store.createGroup({ template: "writing" });
		removeNow = () => h.store.removeGroup(g.id);
		await h.rooms.send(g.id, "你好");
		await h.rooms.idle(g.id);
		expect(await h.store.messages(g.id)).toEqual([]);
	});
});
