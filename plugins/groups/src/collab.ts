import { applyTaskPatch, actorOf, STATUS_LABEL, type Actor, type NewTaskInput, type Task, type TaskPatch, type TasksStore } from "./tasks.ts";
import { MAX_PENDING, newProposal, type Proposal, type ProposalsStore } from "./proposals.ts";
import type { Rooms } from "./room.ts";
import { InputError, type GroupsStore } from "./store.ts";
import type { Bot, Group } from "./types.ts";

export interface CollabDeps {
	store: GroupsStore;
	tasks: TasksStore;
	proposals: ProposalsStore;
	rooms: Pick<Rooms, "send" | "assign">;
	changed(): void;
	now(): number;
}

const nameOf = (bots: readonly Bot[], id: string) => bots.find((b) => b.id === id)?.name ?? "已移出的成员";
const actorName = (a: Actor, bots: readonly Bot[]) => (a.kind === "user" ? "用户" : nameOf(bots, a.botId));

/** A member named the way people and bots write it ("写手", "@写手", "用户"); undefined when nobody matches. */
export function resolveMember(name: unknown, group: Pick<Group, "members">, bots: readonly Bot[]): string | "user" | undefined {
	const n = typeof name === "string" ? name.trim().replace(/^@/, "").toLowerCase() : "";
	if (!n) return undefined;
	if (["用户", "user", "我", "me"].includes(n)) return "user";
	return group.members.map((id) => bots.find((b) => b.id === id)).find((b) => b?.name.toLowerCase() === n)?.id;
}

export function createCollab(deps: CollabDeps) {
	const { store, tasks, proposals } = deps;
	const need = async (groupId: string): Promise<{ group: Group; bots: Bot[] }> => {
		const group = await store.group(groupId);
		if (!group) throw new InputError("no such group");
		return { group, bots: await store.bots() };
	};

	return {
		/** Opens a task and posts its card; the assignee is woken (after the current round when a member asked). */
		async createTask(groupId: string, input: NewTaskInput, actor: Actor): Promise<Task> {
			const { group, bots } = await need(groupId);
			if (group.kind === "direct") throw new InputError("私聊里不用派任务，直接说就行。");
			const reviewer = input.reviewer ? actorOf(input.reviewer, group.members) : undefined;
			if (input.reviewer && !reviewer) throw new InputError("审核人不是这个群的成员。");
			const task = await tasks.add(groupId, { title: String(input.title ?? ""), goal: String(input.goal ?? ""), creator: actor, ...(input.assignee ? { assignee: String(input.assignee) } : {}), ...(reviewer ? { reviewer } : {}) }, deps.now());
			const to = task.assignee ? nameOf(bots, task.assignee) : undefined;
			const text = `${to ? `@${to} ` : ""}${actor.kind === "user" ? "请处理" : "派了"}任务「${task.title}」${task.goal ? `。完成标准：${task.goal}` : ""}${task.reviewer ? `。审核：${actorName(task.reviewer, bots)}` : ""}`;
			if (actor.kind === "bot") await deps.rooms.assign(groupId, actor.botId, text, { taskId: task.id, ...(task.assignee ? { wake: [task.assignee] } : {}) });
			else if (task.assignee) await deps.rooms.send(groupId, text, { taskId: task.id, wake: [task.assignee] });
			else await store.append(groupId, { from: { kind: "user" }, text, taskId: task.id });
			deps.changed();
			return task;
		},

		/** One change to a task; the rules live in applyTaskPatch. A hand-off to a member reviewer wakes that member. */
		async updateTask(groupId: string, taskId: string, patch: TaskPatch, actor: Actor): Promise<{ ok: true; task: Task } | { ok: false; error: string }> {
			const { group, bots } = await need(groupId);
			const cur = await tasks.get(groupId, taskId);
			if (!cur) return { ok: false, error: "没有这个任务。" };
			const r = applyTaskPatch(cur, patch, actor, group.members, deps.now());
			if (!r.ok) return r;
			await tasks.save(groupId, r.task);
			const by = actorName(actor, bots);
			const moved = r.task.status !== cur.status;
			const line = moved ? `${by} 把任务「${r.task.title}」标为${STATUS_LABEL[r.task.status]}${r.task.note ? `：${r.task.note}` : ""}` : `${by} 更新了任务「${r.task.title}」`;
			const reviewer = r.task.reviewer;
			if (moved && r.task.status === "review" && reviewer?.kind === "bot" && !(actor.kind === "bot" && actor.botId === reviewer.botId) && actor.kind === "bot") {
				await deps.rooms.assign(groupId, actor.botId, `@${nameOf(bots, reviewer.botId)} 任务「${r.task.title}」提交审核。${r.task.note ?? ""}${r.task.outputs.length ? ` 产出：${r.task.outputs.join("、")}` : ""}`, { wake: [reviewer.botId] });
			} else if (moved && actor.kind === "bot" && ["review", "done", "blocked"].includes(r.task.status) && r.task.creator.kind === "bot" && r.task.creator.botId !== actor.botId && group.members.includes(r.task.creator.botId)) {
				// The one who handed the task out hears back at once, so the work does not stall until someone asks for progress.
				await deps.rooms.assign(groupId, actor.botId, `@${nameOf(bots, r.task.creator.botId)} 任务「${r.task.title}」${STATUS_LABEL[r.task.status]}。${r.task.note ?? ""}${r.task.outputs.length ? ` 产出：${r.task.outputs.join("、")}` : ""}`, { wake: [r.task.creator.botId] });
			} else {
				await store.append(groupId, { from: { kind: "system" }, text: moved && r.task.status === "review" && reviewer?.kind === "user" ? `${line}，等你审核` : line });
			}
			deps.changed();
			return r;
		},

		/** A member asks to add a new member; the user decides on the card. */
		async propose(groupId: string, by: string, input: Record<string, unknown>): Promise<Proposal> {
			const { group, bots } = await need(groupId);
			if (group.kind === "direct") throw new InputError("私聊里不能加成员。");
			if (!group.members.includes(by)) throw new InputError("只有群里的成员能提议。");
			const all = await proposals.list(groupId);
			const p = newProposal(input, by, bots, all.filter((x) => x.status === "pending").length, proposals.newId(), deps.now());
			await proposals.add(groupId, p);
			await store.append(groupId, { from: { kind: "bot", botId: by }, text: `想添加新成员「${p.name}」${p.intro ? `：${p.intro}` : ""}`, proposalId: p.id });
			deps.changed();
			return p;
		},

		/** The user's answer to a proposal. Allowing makes the member and adds it to the group. */
		async decide(groupId: string, proposalId: string, allow: boolean): Promise<Proposal> {
			const { group } = await need(groupId);
			const p = await proposals.get(groupId, proposalId);
			if (!p) throw new InputError("no such proposal");
			if (p.status !== "pending") throw new InputError("这个提议已经处理过了。");
			if (!allow) {
				const denied: Proposal = { ...p, status: "denied", decidedAt: deps.now() };
				await proposals.save(groupId, denied);
				await store.append(groupId, { from: { kind: "system" }, text: `你拒绝了添加新成员「${p.name}」` });
				deps.changed();
				return denied;
			}
			const bot = await store.saveBot({ name: p.name, intro: p.intro, persona: p.persona, ...(p.runtime ? { runtime: p.runtime } : {}) });
			await store.updateGroup(group.id, (g) => (g.members.includes(bot.id) ? g : { ...g, members: [...g.members, bot.id] }));
			const allowed: Proposal = { ...p, status: "allowed", botId: bot.id, decidedAt: deps.now() };
			await proposals.save(groupId, allowed);
			await store.append(groupId, { from: { kind: "system" }, text: `你同意了：「${bot.name}」加入了群组` });
			deps.changed();
			return allowed;
		},
		MAX_PENDING,
	};
}

export type Collab = ReturnType<typeof createCollab>;
