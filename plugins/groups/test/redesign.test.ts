import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { AgentRunOptions, AgentRunResult } from "@bambao/plugin-sdk";
import { createRooms, type RoomDeps } from "../src/room.ts";
import { cleanBot, cleanImage, createGroupsStore, InputError, mode } from "../src/store.ts";
import { cursorOf, followUpTarget, rootOf, scopeOf, sessionOf, summarizeThreads, withBookkeeping } from "../src/threads.ts";
import { groupSection, planRound, turnPrompt } from "../src/turns.ts";
import type { Bot, Group, GroupMessage } from "../src/types.ts";

const dirs: string[] = [];
const tmp = () => {
	const d = mkdtempSync(join(tmpdir(), "groups-redesign-"));
	dirs.push(d);
	return d;
};
afterEach(() => {
	for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const PNG = "data:image/png;base64,iVBORw0KGgo=";
const bot = (id: string, name: string): Bot => ({ id, name, intro: `${name} intro`, persona: `${name} persona`, createdAt: 0 });
const host = bot("h", "主持人");
const writer = bot("w", "写手");
const bots = [host, writer];
const msg = (seq: number, from: GroupMessage["from"], text: string, extra: Partial<GroupMessage> = {}): GroupMessage => ({ id: `m${seq}`, seq, at: seq, from, text, ...extra });
const U = { kind: "user" } as const;
const B = (botId: string) => ({ kind: "bot", botId }) as const;

function harness(replies: Record<string, (o: AgentRunOptions, n: number) => Partial<AgentRunResult>>) {
	const store = createGroupsStore(tmp());
	const runs: AgentRunOptions[] = [];
	let sessions = 0;
	const deps: RoomDeps = {
		group: (id) => store.group(id),
		updateGroup: (id, fn) => store.updateGroup(id, fn),
		bots: () => store.bots(),
		messages: (id) => store.messages(id),
		append: (id, m) => store.append(id, m),
		roomDir: (id) => store.roomDir(id),
		sessionExists: async () => true,
		register: () => {},
		changed: () => {},
		log: () => {},
		now: () => 0,
		async run(o) {
			runs.push(o);
			const sid = o.sessionId ?? `s${++sessions}`;
			o.onStart?.(sid);
			const name = o.name?.split(" · ")[1] ?? "";
			const r = replies[name]?.(o, runs.length) ?? { text: "[PASS]" };
			return { sessionId: sid, status: "success", access: o.access, text: "", ...r };
		},
	};
	return { store, runs, rooms: createRooms(deps) };
}

describe("avatar pictures", () => {
	it("keeps a small png/jpeg/webp data URL, refuses anything else, and an empty string removes it", () => {
		expect(cleanImage(PNG)).toBe(PNG);
		expect(cleanImage("")).toBe("");
		expect(cleanImage("https://x/y.png")).toBeUndefined();
		expect(cleanImage("data:image/svg+xml;base64,AAAA")).toBeUndefined();
		expect(cleanImage(`data:image/png;base64,${"A".repeat(200_001)}`)).toBeUndefined();
		const made = cleanBot({ name: "画师", image: PNG, hue: 400 }, undefined, 0);
		expect(made).toMatchObject({ image: PNG, hue: 40 });
		expect(cleanBot({ name: "画师" }, made, 0).image).toBe(PNG);
		expect(cleanBot({ name: "画师", image: "" }, made, 0).image).toBeUndefined();
		expect(() => cleanBot({ name: "画师", image: "nope" }, made, 0)).toThrow(InputError);
	});

	it("drops the emoji avatar of bots saved before pictures existed", async () => {
		const dir = tmp();
		writeFileSync(join(dir, "bots.json"), JSON.stringify({ seeded: true, list: [{ id: "a", name: "老成员", avatar: "🤖", intro: "", persona: "", createdAt: 1 }] }));
		const store = createGroupsStore(dir);
		const [b] = await store.bots();
		expect(b).toBeDefined();
		expect(b && "avatar" in b).toBe(false);
	});
});

describe("private chats", () => {
	it("makes one two-person group per member and removes it with the member", async () => {
		const store = createGroupsStore(tmp());
		const [first] = await store.bots();
		const a = await store.directGroup(first?.id as string);
		const again = await store.directGroup(first?.id as string);
		expect(a).toMatchObject({ kind: "direct", members: [first?.id], name: first?.name });
		expect(again.id).toBe(a.id);
		await store.removeBot(first?.id as string);
		expect(await store.group(a.id)).toBeUndefined();
		await expect(store.directGroup("nope")).rejects.toThrow(InputError);
	});

	it("wakes its member for every message without an @", async () => {
		const h = harness({ 写手: () => ({ text: "收到" }) });
		const w = (await h.store.bots()).find((b) => b.preset === "writer") as Bot;
		const g = await h.store.directGroup(w.id);
		const sent = await h.rooms.send(g.id, "你好");
		await h.rooms.idle(g.id);
		expect(sent.mentions).toEqual([w.id]);
		expect((await h.store.messages(g.id)).map((m) => m.text)).toEqual(["你好", "收到"]);
		expect(h.runs[0]?.prompt).toContain("点名让你回答");
		expect(groupSection({ group: g, bot: w, bots: [w], roomDir: "/r" })).toContain("私聊");
	});
});

describe("mention mode", () => {
	it("accepts the mode and answers only to an @", () => {
		expect(mode("mention")).toBe("mention");
		const g = { members: ["h", "w"], mode: "mention" as const };
		expect(planRound(g, "大家好", bots)).toEqual([]);
		expect(planRound(g, "@写手 来", bots)).toEqual(["w"]);
		expect(planRound(g, "@所有人 来", bots)).toEqual(["h", "w"]);
	});

	it("runs nobody (and rates nobody) when nothing is addressed", async () => {
		const h = harness({ 主持人: () => ({ text: "在" }) });
		const g = await h.store.createGroup({ template: "writing", mode: "mention" });
		await h.rooms.send(g.id, "没人点名");
		await h.rooms.idle(g.id);
		expect(h.runs).toHaveLength(0);
		const host = (await h.store.bots()).find((b) => b.preset === "host") as Bot;
		await h.rooms.send(g.id, `@${host.name} 你好`);
		await h.rooms.idle(g.id);
		expect(h.runs).toHaveLength(1);
	});
});

describe("thread helpers", () => {
	const all = [msg(1, U, "起个提纲"), msg(2, B("w"), "提纲好了，你看第二章可以吗？"), msg(3, U, "拆开", { threadRoot: 2 }), msg(4, B("w"), "好的，已拆成两章。需要你确认吗？", { threadRoot: 2 }), msg(5, U, "另一件事")];

	it("splits the main stream from a thread, and a reply to a reply joins the same root", () => {
		expect(scopeOf(all).map((m) => m.seq)).toEqual([1, 2, 5]);
		expect(scopeOf(all, 2).map((m) => m.seq)).toEqual([2, 3, 4]);
		expect(rootOf(all, 2)).toBe(2);
		expect(rootOf(all, 4)).toBe(2);
		expect(rootOf(all, 99)).toBeUndefined();
		expect(rootOf(all, "x")).toBeUndefined();
	});

	it("keeps a session and a cursor per bot per thread, apart from the main stream", () => {
		const g = { id: "g", sessions: {}, cursor: {} } as unknown as Group;
		const a = withBookkeeping(g, undefined, "w", "s-main", 5);
		const b = withBookkeeping(a, 2, "w", "s-thread", 4);
		expect(sessionOf(b, undefined, "w")).toBe("s-main");
		expect(sessionOf(b, 2, "w")).toBe("s-thread");
		expect(sessionOf(b, 3, "w")).toBeUndefined();
		expect(cursorOf(b, 2, "w")).toBe(4);
		expect(cursorOf(b, undefined, "w")).toBe(5);
		expect(g.sessions).toEqual({});
	});

	it("follows up with whoever spoke last", () => {
		expect(followUpTarget(scopeOf(all, 2), ["h", "w"])).toBe("w");
		expect(followUpTarget([msg(1, U, "hi", { mentions: ["h"] })], ["h", "w"])).toBe("h");
		expect(followUpTarget([msg(1, U, "hi")], ["h", "w"])).toBeUndefined();
		expect(followUpTarget(scopeOf(all, 2), ["h"])).toBeUndefined();
	});

	it("lists threads with replies, newest first, with who is in them and what state they are in", () => {
		const list = summarizeThreads(all);
		expect(list).toHaveLength(1);
		expect(list[0]).toMatchObject({ root: 2, replyCount: 2, participants: ["w"], state: "ask" });
		expect(list[0]?.title).toContain("提纲好了");
		expect(summarizeThreads(all, [2])[0]?.state).toBe("running");
		expect(summarizeThreads([msg(1, U, "x")])).toEqual([]);
	});

	it("tells a bot which thread it is in", () => {
		const p = turnPrompt({ group: { name: "g", mode: "host", members: ["h", "w"] }, bot: writer, fresh: [msg(3, U, "拆开", { threadRoot: 2 })], bots, thread: 2 });
		expect(p).toContain("话题串（根消息 #2）");
	});
});

describe("threads in rooms", () => {
	it("keeps a thread's replies, session and context apart from the main stream", async () => {
		const h = harness({ 主持人: (_o, n) => ({ text: `回答${n}` }) });
		const g = await h.store.createGroup({ template: "writing", mode: "mention" });
		const hostBot = (await h.store.bots()).find((b) => b.preset === "host") as Bot;
		const root = await h.rooms.send(g.id, `@${hostBot.name} 起个提纲`);
		await h.rooms.idle(g.id);
		const mainReply = (await h.store.messages(g.id)).find((m) => m.from.kind === "bot") as GroupMessage;
		// A reply in the thread under the host's answer: no @ needed, the host carries on.
		const reply = await h.rooms.send(g.id, "再短一点", { threadRoot: mainReply.seq });
		await h.rooms.idle(g.id);
		expect(reply.mentions).toEqual([hostBot.id]);
		const msgs = await h.store.messages(g.id);
		const inThread = msgs.filter((m) => m.threadRoot === mainReply.seq);
		expect(inThread.map((m) => m.text)).toEqual(["再短一点", "回答2"]);
		expect(msgs.filter((m) => m.threadRoot === undefined).map((m) => m.seq)).toEqual([root.seq, mainReply.seq]);
		const after = await h.store.group(g.id);
		expect(Object.keys(after?.sessions ?? {})).toEqual([hostBot.id]);
		expect(after?.threadSessions?.[String(mainReply.seq)]?.[hostBot.id]).toBeTruthy();
		expect(after?.threadSessions?.[String(mainReply.seq)]?.[hostBot.id]).not.toBe(after?.sessions[hostBot.id]);
		// The thread turn saw the thread only, and its session is a fresh one.
		expect(h.runs[1]?.prompt).toContain("话题串");
		expect(h.runs[1]?.prompt).toContain("再短一点");
		expect(h.runs[1]?.prompt).not.toContain("起个提纲");
		expect(h.runs[1]?.sessionId).toBeUndefined();
	});

	it("posts for people only without waking anyone", async () => {
		const h = harness({ 主持人: () => ({ text: "在" }) });
		const g = await h.store.createGroup({ template: "writing" });
		const first = await h.store.append(g.id, { from: { kind: "bot", botId: g.members[0] as string }, text: "你好" });
		await h.rooms.send(g.id, "只给人看", { threadRoot: first.seq, peopleOnly: true });
		await h.rooms.idle(g.id);
		expect(h.runs).toHaveLength(0);
		expect((await h.store.messages(g.id)).at(-1)).toMatchObject({ text: "只给人看", threadRoot: first.seq });
	});

	it("shows the thread a turn is running in", async () => {
		let seen: number | undefined;
		const h = harness({});
		const g = await h.store.createGroup({ template: "writing" });
		const first = await h.store.append(g.id, { from: { kind: "bot", botId: g.members[0] as string }, text: "你好" });
		const slow = createRooms({
			group: (id) => h.store.group(id),
			updateGroup: (id, fn) => h.store.updateGroup(id, fn),
			bots: () => h.store.bots(),
			messages: (id) => h.store.messages(id),
			append: (id, m) => h.store.append(id, m),
			roomDir: (id) => h.store.roomDir(id),
			sessionExists: async () => true,
			register: () => {},
			changed: () => {},
			log: () => {},
			now: () => 0,
			run: async (o) => {
				seen = slowRooms().running(g.id)?.threadRoot;
				return { sessionId: "s", status: "success", access: o.access, text: "ok" };
			},
		});
		const slowRooms = () => slow;
		await slow.send(g.id, "继续", { threadRoot: first.seq });
		await slow.idle(g.id);
		expect(seen).toBe(first.seq);
	});
});

describe("files a turn changed", () => {
	it("lists new and changed files, skipping dot folders and node_modules", async () => {
		const { mkdirSync, writeFileSync: write } = await import("node:fs");
		const { snapshotDir, changedFiles } = await import("../src/files.ts");
		const dir = tmp();
		write(join(dir, "a.md"), "one");
		mkdirSync(join(dir, "node_modules"));
		write(join(dir, "node_modules", "x.js"), "x");
		mkdirSync(join(dir, "notes"));
		const before = await snapshotDir(dir);
		write(join(dir, "a.md"), "one two");
		write(join(dir, "notes", "b.md"), "new");
		write(join(dir, ".hidden"), "h");
		const after = await snapshotDir(dir);
		expect(Object.keys(before)).toEqual(["a.md"]);
		expect(changedFiles(before, after)).toEqual(["a.md", "notes/b.md"]);
	});

	it("puts them on the reply of a member who worked alone", async () => {
		const { writeFileSync: write } = await import("node:fs");
		const { snapshotDir } = await import("../src/files.ts");
		const store = createGroupsStore(tmp());
		const g = await store.createGroup({ template: "writing" });
		let n = 0;
		const rooms = createRooms({
			group: (id) => store.group(id),
			updateGroup: (id, fn) => store.updateGroup(id, fn),
			bots: () => store.bots(),
			messages: (id) => store.messages(id),
			append: (id, m) => store.append(id, m),
			roomDir: (id) => store.roomDir(id),
			snapshot: (id) => snapshotDir(store.roomDir(id)),
			sessionExists: async () => true,
			register: () => {},
			changed: () => {},
			log: () => {},
			now: () => 0,
			run: async (o) => {
				write(join(o.cwd, `draft${++n}.md`), "text");
				return { sessionId: "s", status: "success", access: o.access, text: "写好了" };
			},
		});
		await rooms.send(g.id, "写一份");
		await rooms.idle(g.id);
		const reply = (await store.messages(g.id)).find((m) => m.from.kind === "bot");
		expect(reply?.files).toEqual(["draft1.md"]);
	});
});
