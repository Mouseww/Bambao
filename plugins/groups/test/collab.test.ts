import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { AgentRunOptions, AgentRunResult } from "@bambao/plugin-sdk";
import { createCollab, resolveMember } from "../src/collab.ts";
import { MAX_PENDING, createProposalsStore, newProposal } from "../src/proposals.ts";
import { createRooms, type RoomDeps } from "../src/room.ts";
import { InputError, createGroupsStore } from "../src/store.ts";
import { applyTaskPatch, createTasksStore, newTask, type Actor, type Task } from "../src/tasks.ts";
import type { Bot } from "../src/types.ts";

const dirs: string[] = [];
const tmp = () => {
	const d = mkdtempSync(join(tmpdir(), "groups-collab-"));
	dirs.push(d);
	return d;
};
afterEach(() => {
	for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const USER: Actor = { kind: "user" };
const bot = (id: string): Actor => ({ kind: "bot", botId: id });
const members = ["a", "b", "c"];
const task = (extra: Partial<Task> = {}): Task => ({ id: "t", title: "写提纲", goal: "11 章", creator: USER, status: "open", outputs: [], createdAt: 0, updatedAt: 0, ...extra });
const patch = (t: Task, p: Parameters<typeof applyTaskPatch>[1], who: Actor) => applyTaskPatch(t, p, who, members, 1);

describe("task rules", () => {
	it("needs a title and an assignee who is a member", () => {
		expect(() => newTask({ title: "  " }, USER, members, "x", 0)).toThrow(InputError);
		expect(() => newTask({ title: "t", assignee: "zzz" }, USER, members, "x", 0)).toThrow(InputError);
		expect(() => newTask({ title: "t", reviewer: "zzz" }, USER, members, "x", 0)).toThrow(InputError);
		expect(newTask({ title: "t", assignee: "a", reviewer: "user" }, USER, members, "x", 5)).toMatchObject({ assignee: "a", reviewer: { kind: "user" }, status: "open", createdAt: 5 });
	});

	it("lets only the reviewer mark a task done, so nobody approves its own work", () => {
		const t = task({ assignee: "a", reviewer: bot("b"), status: "review" });
		expect(patch(t, { status: "done" }, bot("a"))).toMatchObject({ ok: false });
		expect(patch(t, { status: "done" }, USER)).toMatchObject({ ok: false });
		expect(patch(t, { status: "done" }, bot("b"))).toMatchObject({ ok: true, task: { status: "done" } });
		const byUser = task({ assignee: "a", reviewer: USER });
		expect(patch(byUser, { status: "done" }, bot("a"))).toMatchObject({ ok: false, error: expect.stringContaining("用户") });
		expect(patch(byUser, { status: "done" }, USER)).toMatchObject({ ok: true });
		expect(patch(task({ assignee: "a" }), { status: "done" }, bot("a"))).toMatchObject({ ok: true });
	});

	it("keeps the reviewer from being swapped by the member being reviewed, and sets the first one freely", () => {
		expect(patch(task({ assignee: "a" }), { reviewer: "a" }, bot("a"))).toMatchObject({ ok: true });
		const t = task({ assignee: "a", reviewer: bot("b") });
		expect(patch(t, { reviewer: "a" }, bot("a"))).toMatchObject({ ok: false });
		expect(patch(t, { reviewer: "a" }, bot("b"))).toMatchObject({ ok: true });
		expect(patch(t, { reviewer: "a" }, USER)).toMatchObject({ ok: true });
	});

	it("lets anyone take an open task, but not take one someone already has", () => {
		expect(patch(task(), { assignee: "b" }, bot("b"))).toMatchObject({ ok: true, task: { assignee: "b" } });
		const held = task({ assignee: "a", creator: bot("c") });
		expect(patch(held, { assignee: "b" }, bot("b"))).toMatchObject({ ok: false });
		expect(patch(held, { assignee: "b" }, bot("c"))).toMatchObject({ ok: true });
		expect(patch(held, { assignee: "b" }, USER)).toMatchObject({ ok: true });
		expect(patch(held, { assignee: "zzz" }, USER)).toMatchObject({ ok: false });
	});

	it("lets only the creator or the user cancel, rejects unknown statuses, and collects outputs", () => {
		const t = task({ creator: bot("c"), assignee: "a" });
		expect(patch(t, { status: "cancelled" }, bot("a"))).toMatchObject({ ok: false });
		expect(patch(t, { status: "cancelled" }, bot("c"))).toMatchObject({ ok: true });
		expect(patch(t, { status: "nope" }, USER)).toMatchObject({ ok: false });
		const r = patch(patch(t, { outputs: ["a.md", "b.md"] }, bot("a")).ok ? (patch(t, { outputs: ["a.md", "b.md"] }, bot("a")) as { task: Task }).task : t, { outputs: "a.md", note: "做到第 7 章" }, bot("a"));
		expect(r).toMatchObject({ ok: true, task: { outputs: ["a.md", "b.md"], note: "做到第 7 章" } });
		expect(patch(t, { title: " " }, USER)).toMatchObject({ ok: false });
	});
});

describe("proposal rules", () => {
	const known = [{ name: "写手" }];
	it("needs a name and a persona, refuses a taken name, and caps the ones waiting", () => {
		expect(() => newProposal({ persona: "x" }, "a", known, 0, "p", 0)).toThrow(InputError);
		expect(() => newProposal({ name: "新人" }, "a", known, 0, "p", 0)).toThrow(InputError);
		expect(() => newProposal({ name: "写手", persona: "x" }, "a", known, 0, "p", 0)).toThrow(InputError);
		expect(() => newProposal({ name: "新人", persona: "x" }, "a", known, MAX_PENDING, "p", 0)).toThrow(InputError);
		expect(newProposal({ name: " 新 人@", persona: "x", runtime: "codex", intro: "i" }, "a", known, 0, "p", 3)).toMatchObject({ name: "新人", runtime: "codex", status: "pending", by: "a" });
	});
});

describe("resolving members by name", () => {
	const bots = [{ id: "a", name: "写手" }, { id: "b", name: "Critic" }] as Bot[];
	it("matches names loosely and knows the user", () => {
		expect(resolveMember("@写手", { members: ["a", "b"] }, bots)).toBe("a");
		expect(resolveMember("critic", { members: ["a", "b"] }, bots)).toBe("b");
		expect(resolveMember("用户", { members: ["a"] }, bots)).toBe("user");
		expect(resolveMember("critic", { members: ["a"] }, bots)).toBeUndefined();
		expect(resolveMember("", { members: ["a"] }, bots)).toBeUndefined();
	});
});

function setup(replies: Record<string, (o: AgentRunOptions) => Partial<AgentRunResult>> = {}) {
	const dir = tmp();
	const store = createGroupsStore(dir);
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
			return { sessionId: sid, status: "success", access: o.access, text: "", ...(replies[name]?.(o) ?? { text: "[PASS]" }) };
		},
	};
	const rooms = createRooms(deps);
	const tasks = createTasksStore(dir, async (id) => (await store.group(id))?.members ?? []);
	const proposals = createProposalsStore(dir);
	const collab = createCollab({ store, tasks, proposals, rooms, changed: () => {}, now: () => 0 });
	return { store, rooms, tasks, proposals, collab, runs };
}

const byName = async (s: ReturnType<typeof setup>, name: string) => (await s.store.bots()).find((b) => b.name === name) as Bot;

describe("collab", () => {
	it("posts a card for a task the user hands to a member, and wakes that member", async () => {
		const s = setup({ 写手: () => ({ text: "开工" }) });
		const g = await s.store.createGroup({ template: "writing", mode: "mention" });
		const w = await byName(s, "写手");
		const t = await s.collab.createTask(g.id, { title: "写提纲", goal: "11 章", assignee: w.id, reviewer: "user" }, USER);
		await s.rooms.idle(g.id);
		const msgs = await s.store.messages(g.id);
		expect(msgs[0]).toMatchObject({ taskId: t.id, from: { kind: "user" }, mentions: [w.id] });
		expect(msgs[0]?.text).toContain("写提纲");
		expect(msgs[1]?.text).toBe("开工");
		expect(await s.tasks.list(g.id)).toHaveLength(1);
		await expect(s.collab.createTask(g.id, { title: "" }, USER)).rejects.toThrow(InputError);
	});

	it("an unassigned task from the user is just a card, nobody is woken", async () => {
		const s = setup({ 主持人: () => ({ text: "在" }) });
		const g = await s.store.createGroup({ template: "writing" });
		await s.collab.createTask(g.id, { title: "写前言" }, USER);
		await s.rooms.idle(g.id);
		expect(s.runs).toHaveLength(0);
		expect((await s.store.messages(g.id))[0]?.taskId).toBeTruthy();
	});

	it("a member's task wakes the assignee after the current round; a hand-off to review wakes the reviewer", async () => {
		const s = setup({ 评审: () => ({ text: "看过了" }), 写手: () => ({ text: "收到" }) });
		const g = await s.store.createGroup({ template: "writing", mode: "mention" });
		const [h, w, c] = [await byName(s, "主持人"), await byName(s, "写手"), await byName(s, "评审")];
		const t = await s.collab.createTask(g.id, { title: "改稿", assignee: w.id, reviewer: c.id }, bot(h.id));
		await s.rooms.idle(g.id);
		expect(s.runs[0]?.name).toContain("写手");
		expect(s.runs[0]?.prompt).toContain("主持人 点名让你回答");
		const done = await s.collab.updateTask(g.id, t.id, { status: "done" }, bot(w.id));
		expect(done.ok).toBe(false);
		const review = await s.collab.updateTask(g.id, t.id, { status: "review", note: "改完了", outputs: ["a.md"] }, bot(w.id));
		expect(review.ok).toBe(true);
		await s.rooms.idle(g.id);
		expect(s.runs.at(-1)?.name).toContain("评审");
		const ok = await s.collab.updateTask(g.id, t.id, { status: "done", result: "通过" }, bot(c.id));
		expect(ok).toMatchObject({ ok: true, task: { status: "done", result: "通过" } });
		expect((await s.store.messages(g.id)).at(-1)?.text).toContain("任务「改稿」完成");
	});

	it("a task awaiting the user's review says so in the group", async () => {
		const s = setup();
		const g = await s.store.createGroup({ template: "writing", mode: "mention" });
		const w = await byName(s, "写手");
		const t = await s.collab.createTask(g.id, { title: "改稿", assignee: w.id, reviewer: "user" }, USER);
		await s.rooms.idle(g.id);
		await s.collab.updateTask(g.id, t.id, { status: "review" }, bot(w.id));
		expect((await s.store.messages(g.id)).at(-1)?.text).toContain("等你审核");
		expect(await s.collab.updateTask(g.id, "nope", {}, USER)).toMatchObject({ ok: false });
	});

	it("no tasks in a private chat", async () => {
		const s = setup();
		const w = await byName(s, "写手");
		const d = await s.store.directGroup(w.id);
		await expect(s.collab.createTask(d.id, { title: "x" }, USER)).rejects.toThrow(InputError);
		await expect(s.collab.propose(d.id, w.id, { name: "新人", persona: "x" })).rejects.toThrow(InputError);
	});

	it("a proposed member does not exist until the user allows it, then joins the group", async () => {
		const s = setup();
		const g = await s.store.createGroup({ template: "writing" });
		const h = await byName(s, "主持人");
		const p = await s.collab.propose(g.id, h.id, { name: "插画师", intro: "画示意图", persona: "简洁" });
		expect((await s.store.messages(g.id)).at(-1)).toMatchObject({ proposalId: p.id, from: { kind: "bot", botId: h.id } });
		expect((await s.store.bots()).some((b) => b.name === "插画师")).toBe(false);
		const out = await s.collab.decide(g.id, p.id, true);
		expect(out).toMatchObject({ status: "allowed" });
		const made = (await s.store.bots()).find((b) => b.name === "插画师") as Bot;
		expect((await s.store.group(g.id))?.members).toContain(made.id);
		await expect(s.collab.decide(g.id, p.id, true)).rejects.toThrow(InputError);
	});

	it("a denied proposal makes nothing, and an outsider cannot propose", async () => {
		const s = setup();
		const g = await s.store.createGroup({ template: "writing" });
		const h = await byName(s, "主持人");
		const p = await s.collab.propose(g.id, h.id, { name: "插画师", persona: "简洁" });
		expect(await s.collab.decide(g.id, p.id, false)).toMatchObject({ status: "denied" });
		expect((await s.store.bots()).some((b) => b.name === "插画师")).toBe(false);
		const other = await s.store.saveBot({ name: "路人", persona: "x" });
		await expect(s.collab.propose(g.id, other.id, { name: "新人", persona: "x" })).rejects.toThrow(InputError);
	});
});
