import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { createJsonStore } from "@bambao/plugin-sdk";
import { InputError, validId } from "./store.ts";

/** Who does something: the user, or one member. */
export type Actor = { kind: "user" } | { kind: "bot"; botId: string };

export const TASK_STATUSES = ["open", "doing", "blocked", "review", "done", "cancelled"] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

/** A piece of work one member asks of another (or the user of a member): who asked, who has it, who checks it, where it stands. */
export interface Task {
	id: string;
	title: string;
	/** What "done" looks like. */
	goal: string;
	creator: Actor;
	/** One member, or nobody (open for anyone to take). */
	assignee?: string;
	/** Who may mark it done. With a reviewer, nobody else can. */
	reviewer?: Actor;
	status: TaskStatus;
	/** Files or links the work produced. */
	outputs: string[];
	/** What came of it, once done. */
	result?: string;
	/** The latest hand-off note, or why it is blocked. */
	note?: string;
	createdAt: number;
	updatedAt: number;
}

export interface TaskPatch {
	title?: unknown;
	goal?: unknown;
	assignee?: unknown;
	reviewer?: unknown;
	status?: unknown;
	outputs?: unknown;
	result?: unknown;
	note?: unknown;
}

const clip = (v: unknown, n: number): string => (typeof v === "string" ? v.trim().slice(0, n) : "");
export const sameActor = (a: Actor | undefined, b: Actor | undefined): boolean => Boolean(a && b && a.kind === b.kind && (a.kind === "user" || a.botId === (b as { botId: string }).botId));
export const statusOf = (v: unknown): TaskStatus | undefined => (TASK_STATUSES as readonly string[]).includes(v as string) ? (v as TaskStatus) : undefined;

/** A reviewer or creator as the client named it: "user" or a member id that is in the group. */
export function actorOf(value: unknown, members: readonly string[]): Actor | undefined {
	if (value === "user") return { kind: "user" };
	return typeof value === "string" && members.includes(value) ? { kind: "bot", botId: value } : undefined;
}

export interface NewTaskInput {
	title?: unknown;
	goal?: unknown;
	assignee?: unknown;
	reviewer?: unknown;
}

/** A new task, cleaned. Throws without a title or with an assignee who is not a member. */
export function newTask(input: NewTaskInput, creator: Actor, members: readonly string[], id: string, now: number): Task {
	const title = clip(input.title, 80);
	if (!title) throw new InputError("task needs a title");
	const assignee = input.assignee ? String(input.assignee) : undefined;
	if (assignee && !members.includes(assignee)) throw new InputError("assignee is not a member");
	const reviewer = input.reviewer ? actorOf(input.reviewer, members) : undefined;
	if (input.reviewer && !reviewer) throw new InputError("reviewer is not a member");
	const goal = clip(input.goal, 1000);
	return { id, title, goal, creator, ...(assignee ? { assignee } : {}), ...(reviewer ? { reviewer } : {}), status: "open", outputs: [], createdAt: now, updatedAt: now };
}

export type TaskResult = { ok: true; task: Task } | { ok: false; error: string };

/**
 * One change to a task by `actor`. The rules that matter: a task with a reviewer is marked done by that reviewer alone (so a
 * member cannot approve its own work); the reviewer, once named, is changed only by the reviewer, the creator or the user;
 * a task someone already has is taken over only by the user or its creator; a task with no assignee can be taken by anyone.
 */
export function applyTaskPatch(task: Task, patch: TaskPatch, actor: Actor, members: readonly string[], now: number): TaskResult {
	const fail = (error: string): TaskResult => ({ ok: false, error });
	const isUser = actor.kind === "user";
	let next: Task = { ...task };

	if (patch.title !== undefined) {
		const title = clip(patch.title, 80);
		if (!title) return fail("标题不能为空。");
		next = { ...next, title };
	}
	if (patch.goal !== undefined) next = { ...next, goal: clip(patch.goal, 1000) };

	if (patch.assignee !== undefined) {
		const to = patch.assignee === "" || patch.assignee === null ? undefined : String(patch.assignee);
		if (to && !members.includes(to)) return fail("负责人不是这个群的成员。");
		const mine = actor.kind === "bot" && task.assignee === actor.botId;
		const takingOpen = !task.assignee && actor.kind === "bot" && to === actor.botId;
		if (!(isUser || sameActor(actor, task.creator) || mine || takingOpen || !task.assignee)) return fail("这个任务已经有人负责，只有发起人、用户或负责人自己能改负责人。");
		const { assignee: _old, ...rest } = next;
		next = to ? { ...rest, assignee: to } : rest;
	}

	if (patch.reviewer !== undefined) {
		const to = patch.reviewer === "" || patch.reviewer === null ? undefined : actorOf(patch.reviewer, members);
		if (patch.reviewer && !to) return fail("审核人不是这个群的成员。");
		if (task.reviewer && !(isUser || sameActor(actor, task.reviewer) || sameActor(actor, task.creator))) return fail("审核人定下之后，只有审核人、发起人或用户能改。");
		const { reviewer: _old, ...rest } = next;
		next = to ? { ...rest, reviewer: to } : rest;
	}

	if (patch.status !== undefined) {
		const status = statusOf(patch.status);
		if (!status) return fail("状态不对。可选：open、doing、blocked、review、done、cancelled。");
		const reviewer = next.reviewer;
		if (status === "done" && reviewer && !sameActor(actor, reviewer)) return fail(reviewer.kind === "user" ? "这个任务由用户审核，只有用户能标完成。请改成 review（待审）并写清做到哪、产出在哪。" : "这个任务有审核人，只有审核人能标完成。请改成 review（待审）。");
		if (status === "cancelled" && !(isUser || sameActor(actor, task.creator))) return fail("只有发起人或用户能取消任务。");
		next = { ...next, status };
	}

	if (patch.outputs !== undefined) {
		const add = (Array.isArray(patch.outputs) ? patch.outputs : [patch.outputs]).map((o) => clip(o, 300)).filter(Boolean);
		next = { ...next, outputs: [...new Set([...next.outputs, ...add])].slice(0, 30) };
	}
	if (patch.result !== undefined) next = { ...next, result: clip(patch.result, 1000) };
	if (patch.note !== undefined) next = { ...next, note: clip(patch.note, 1000) };
	return { ok: true, task: { ...next, updatedAt: now } };
}

export const STATUS_LABEL: Record<TaskStatus, string> = { open: "待办", doing: "进行中", blocked: "受阻", review: "待审", done: "完成", cancelled: "已取消" };

export interface TasksStore {
	list(groupId: string): Promise<Task[]>;
	get(groupId: string, id: string): Promise<Task | undefined>;
	add(groupId: string, task: Omit<Task, "id" | "createdAt" | "updatedAt" | "status" | "outputs">, now?: number): Promise<Task>;
	save(groupId: string, task: Task): Promise<void>;
	removeGroup(groupId: string): Promise<void>;
}

/** Tasks of every group, one JSON file per group under `<dataDir>/tasks/`. */
export function createTasksStore(dataDir: string, members: (groupId: string) => Promise<string[]>, now: () => number = Date.now): TasksStore {
	const dir = join(dataDir, "tasks");
	mkdirSync(dir, { recursive: true });
	const stores = new Map<string, ReturnType<typeof createJsonStore<{ list: Task[] }>>>();
	const of = (groupId: string) => {
		const key = validId(groupId);
		let s = stores.get(key);
		if (!s) {
			s = createJsonStore<{ list: Task[] }>(join(dir, `${key}.json`), () => ({ list: [] }));
			stores.set(key, s);
		}
		return s;
	};
	return {
		async list(groupId) {
			return (await of(groupId).read()).list;
		},
		async get(groupId, id) {
			return (await of(groupId).read()).list.find((t) => t.id === id);
		},
		async add(groupId, input, at = now()) {
			const task = newTask({ title: input.title, goal: input.goal, assignee: input.assignee, reviewer: input.reviewer ? (input.reviewer.kind === "user" ? "user" : input.reviewer.botId) : undefined }, input.creator, await members(groupId), randomUUID().slice(0, 8), at);
			await of(groupId).update((c) => ({ list: [...c.list, task] }));
			return task;
		},
		async save(groupId, task) {
			await of(groupId).update((c) => ({ list: c.list.map((t) => (t.id === task.id ? task : t)) }));
		},
		async removeGroup(groupId) {
			stores.delete(validId(groupId));
			await rm(join(dir, `${validId(groupId)}.json`), { force: true });
		},
	};
}
