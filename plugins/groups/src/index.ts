import { definePlugin } from "@bambao/plugin-sdk";
import { TEMPLATES } from "./presets.ts";
import { createRooms } from "./room.ts";
import { access, createGroupsStore, effectiveAccess, hops, InputError, memberIdsFrom, mode, validId } from "./store.ts";
import { groupSection } from "./turns.ts";
import { readHistory } from "./history.ts";
import { filesWithAuthors, listFiles, snapshotDir } from "./files.ts";
import { groupProjects, pickProject, readInProject, taskAccess } from "./projects.ts";
import { exportJson, exportMarkdown, forwardText, parseImport } from "./transfer.ts";
import { createCollab, resolveMember } from "./collab.ts";
import { createProposalsStore } from "./proposals.ts";
import { createTasksStore, STATUS_LABEL, TASK_STATUSES, type Actor } from "./tasks.ts";
import { recallRefusal } from "./recall.ts";
import { rootOf, scopeOf, summarizeThreads } from "./threads.ts";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Group, GroupMessage } from "./types.ts";
import { MAX_CONCURRENCY, MAX_TEXT } from "./types.ts";

const NAME = "groups";
/** Messages a client gets when it opens a group; older ones stay on disk. */
const OPEN_MESSAGES = 300;

export interface GroupSummary extends Group {
	last: Pick<GroupMessage, "from" | "text" | "at"> | null;
	running: boolean;
}

export default definePlugin({
	name: NAME,
	version: "0.1.0",
	optional: true,
	async setup(ctx) {
		// Bots run through the in-process session host (runAgent); the terminal build has none.
		if (ctx.host !== "server") return;

		const store = createGroupsStore(ctx.dataDir);
		// A trial left over from a run that ended before it was finished or ended has no place in the library.
		await store.purgeTrials().catch(() => undefined);
		/** Bot session -> where it belongs, so the context provider can hand it its persona. */
		const registry = new Map<string, { groupId: string; botId: string }>();
		for (const g of await store.groups()) {
			for (const [botId, sid] of Object.entries(g.sessions)) registry.set(sid, { groupId: g.id, botId });
			for (const perBot of Object.values(g.threadSessions ?? {})) for (const [botId, sid] of Object.entries(perBot)) registry.set(sid, { groupId: g.id, botId });
		}

		/** A missing or switched-off modes plugin just means the bot runs on its persona alone. */
		const modeBody = async (id: string): Promise<string> => {
			try {
				return ((await ctx.callPlugin("modes", "get", { id })) as { body?: string }).body ?? "";
			} catch {
				return "";
			}
		};

		const rooms = createRooms({
			group: (id) => store.group(id),
			updateGroup: (id, fn) => store.updateGroup(id, fn),
			bots: () => store.bots(),
			modeBody,
			messages: (id) => store.messages(id),
			append: (id, m) => store.append(id, m),
			run: (o) => ctx.runAgent(o),
			rate: (o) => ctx.runAgent(o),
			sessionExists: (id) => ctx.sessionExists(id),
			roomDir: (id) => store.roomDir(id),
			snapshot: (id) => snapshotDir(store.roomDir(id)),
			register: (sid, groupId, botId) => registry.set(sid, { groupId, botId }),
			changed: () => ctx.notifyChanged(),
			log: (m) => ctx.log.warn(m),
			now: () => Date.now(),
		});
		ctx.onDispose(() => rooms.stopAll());

		const tasks = createTasksStore(ctx.dataDir, async (id) => (await store.group(id))?.members ?? []);
		const proposals = createProposalsStore(ctx.dataDir);
		const collab = createCollab({ store, tasks, proposals, rooms, changed: () => ctx.notifyChanged(), now: () => Date.now() });

		const requireGroup = async (params: Record<string, unknown>): Promise<Group> => {
			const g = await store.group(validId(params.id));
			if (!g) throw new InputError("no such group");
			return g;
		};
		/** Client input errors surface as the message; anything else is logged with detail and reported plainly. */
		const handle =
			<T>(fn: (p: Record<string, unknown>) => Promise<T>) =>
			async (params: Record<string, unknown>): Promise<T> => {
				try {
					return await fn(params ?? {});
				} catch (err) {
					if (err instanceof InputError) throw err;
					ctx.log.error(`groups: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
					throw new Error("groups: internal error");
				}
			};

		// Where the bots' working folders live: the app hides their sessions and folders from its lists by this root.
		ctx.rpc("info", () => ({ root: store.roomsDir }));

		ctx.rpc(
			"list",
			handle(async () => {
				const groups = await store.groups();
				const summaries: GroupSummary[] = await Promise.all(
					groups.map(async (g) => {
						const msgs = await store.messages(g.id);
						const last = msgs[msgs.length - 1];
						return { ...g, last: last ? { from: last.from, text: last.text.slice(0, 200), at: last.at } : null, running: rooms.running(g.id) !== null };
					}),
				);
				return { groups: summaries, bots: await store.bots(), templates: TEMPLATES };
			}),
		);

		ctx.rpc(
			"get",
			handle(async (p) => {
				const group = await requireGroup(p);
				const messages = await store.messages(group.id);
				return { group, messages: messages.slice(-OPEN_MESSAGES), running: rooms.running(group.id), dir: store.roomDir(group.id), tasks: await tasks.list(group.id), proposals: await proposals.list(group.id) };
			}),
		);

		ctx.rpc(
			"create",
			handle(async (p) => {
				const group = await store.createGroup({ name: p.name, topic: p.topic, members: p.members, mode: p.mode, template: p.template });
				ctx.notifyChanged();
				return { group };
			}),
		);

		ctx.rpc(
			"update",
			handle(async (p) => {
				const cur = await requireGroup(p);
				const bots = await store.bots();
				const direct = cur.kind === "direct";
				const locked = direct && Boolean(bots.find((b) => b.id === cur.members[0])?.trial);
				if (locked) for (const k of ["access", "network", "mcp", "projects"]) delete (p as Record<string, unknown>)[k];
				const group = await store.updateGroup(cur.id, (g) => ({
					...g,
					...(typeof p.name === "string" && p.name.trim() ? { name: p.name.trim().slice(0, 40) } : {}),
					...(direct && typeof p.title === "string" ? { title: p.title.trim().slice(0, 60) } : {}),
					...(typeof p.topic === "string" ? { topic: p.topic.trim().slice(0, 200) } : {}),
					...(p.members !== undefined && !direct ? { members: memberIdsFrom(p.members, bots) } : {}),
					...(p.mode !== undefined && !direct ? { mode: mode(p.mode) } : {}),
					...(p.access !== undefined ? { access: access(p.access) } : {}),
					...(p.maxHops !== undefined ? { maxHops: hops(p.maxHops) } : {}),
					...(p.concurrency !== undefined ? { concurrency: Math.min(MAX_CONCURRENCY, Math.max(1, Math.trunc(Number(p.concurrency)) || 1)) } : {}),
					...(p.relevance && typeof p.relevance === "object" ? { relevance: Object.fromEntries(Object.entries(p.relevance as Record<string, unknown>).filter(([id]) => g.members.includes(id)).map(([id, v]) => [id, Math.min(10, Math.max(0, Math.round(Number(v)) || 0))])) } : {}),
					...(Array.isArray(p.projects) ? { projects: [...new Set(p.projects.map(String))].slice(0, 30) } : {}),
					...(typeof p.network === "boolean" ? { network: p.network } : {}),
					...(typeof p.mcp === "boolean" ? { mcp: p.mcp } : {}),
					...(typeof p.archived === "boolean" ? { archived: p.archived } : {}),
				}));
				if (p.archived === true) rooms.stop(cur.id);
				ctx.notifyChanged();
				return { group };
			}),
		);

		ctx.rpc(
			"remove",
			handle(async (p) => {
				const id = validId(p.id);
				rooms.stop(id);
				const ok = await store.removeGroup(id);
				await Promise.all([tasks.removeGroup(id), proposals.removeGroup(id)]);
				ctx.notifyChanged();
				return { ok };
			}),
		);

		ctx.rpc(
			"send",
			handle(async (p) => {
				const group = await requireGroup(p);
				const text = typeof p.text === "string" ? p.text.trim() : "";
				if (!text) throw new InputError("empty message");
				if (text.length > MAX_TEXT) throw new InputError("message too long");
				if (!group.members.length) throw new InputError("group has no members");
				let threadRoot: number | undefined;
				if (p.threadRoot !== undefined && p.threadRoot !== null) {
					threadRoot = rootOf(await store.messages(group.id), p.threadRoot);
					if (threadRoot === undefined) throw new InputError("no such thread");
				}
				return { message: await rooms.send(group.id, text, { ...(threadRoot !== undefined ? { threadRoot } : {}), ...(p.peopleOnly === true ? { peopleOnly: true } : {}) }) };
			}),
		);

		ctx.rpc(
			"rerun",
			handle(async (p) => {
				const group = await requireGroup(p);
				if (typeof p.seq !== "number" || !Number.isInteger(p.seq)) throw new InputError("bad seq");
				const botId = typeof p.botId === "string" ? p.botId : undefined;
				const ok = await rooms.rerun(group.id, p.seq, botId);
				if (!ok) throw new InputError("no such message");
				return { ok };
			}),
		);

		ctx.rpc(
			"stop",
			handle(async (p) => ({ ok: rooms.stop(validId(p.id)) })),
		);

		ctx.rpc(
			"clear",
			handle(async (p) => {
				const group = await requireGroup(p);
				rooms.stop(group.id);
				await rooms.idle(group.id);
				await store.clearMessages(group.id);
				// The bots' sessions remember the old talk; starting new ones makes "clear" mean what it says.
				await store.updateGroup(group.id, (g) => ({ ...g, sessions: {}, cursor: {}, threadSessions: undefined, threadCursor: undefined, relevance: undefined }));
				ctx.notifyChanged();
				return { ok: true };
			}),
		);

		ctx.rpc(
			"message.recall",
			handle(async (p) => {
				const group = await requireGroup(p);
				const seq = Number(p.seq);
				// A round in flight may still be reading what is being taken back.
				if (rooms.running(group.id)) throw new InputError("正在回复，先停止再撤回");
				const why = recallRefusal(await store.messages(group.id), seq);
				if (why) throw new InputError(why);
				await store.removeMessage(group.id, seq);
				ctx.notifyChanged();
				return { ok: true };
			}),
		);

		ctx.rpc(
			"export",
			handle(async (p) => {
				const group = await requireGroup(p);
				const bots = await store.bots();
				if (p.format === "markdown") return { filename: `${group.name}.md`, content: exportMarkdown(group, bots, await store.allMessages(group.id)) };
				return { filename: `${group.name}.group.json`, content: exportJson(group, bots) };
			}),
		);

		ctx.rpc(
			"import",
			handle(async (p) => {
				const data = parseImport(p.data);
				const existing = await store.bots();
				const ids: string[] = [];
				for (const b of data.bots) {
					// A bot with the same name is reused (merged), so importing twice does not pile up copies.
					const same = existing.find((e) => e.name.toLowerCase() === String(b.name ?? "").toLowerCase());
					const bot = same ?? (await store.saveBot({ ...b, id: undefined, access: undefined }));
					if (!same) existing.push(bot);
					ids.push(bot.id);
				}
				const group = await store.createGroup({ name: data.name, topic: data.topic, members: ids, mode: data.mode });
				const patched = await store.updateGroup(group.id, (g) => ({ ...g, access: access(data.access), maxHops: hops(data.maxHops), ...(typeof data.network === "boolean" ? { network: data.network } : {}), ...(typeof data.mcp === "boolean" ? { mcp: data.mcp } : {}) }));
				ctx.notifyChanged();
				return { group: patched ?? group };
			}),
		);

		ctx.rpc(
			"forward",
			handle(async (p) => {
				const from = await requireGroup({ id: p.from });
				const to = await requireGroup({ id: p.to });
				const seq = Number(p.seq);
				const msg = (await store.allMessages(from.id)).find((m) => m.seq === seq);
				if (!msg) throw new InputError("no such message");
				const text = forwardText(from.name, msg, await store.bots());
				if (p.respond === true && to.members.length) return { message: await rooms.send(to.id, text) };
				const message = await store.append(to.id, { from: { kind: "user" }, text });
				ctx.notifyChanged();
				return { message };
			}),
		);

		// The private chat with one member (made on first use).
		ctx.rpc(
			"direct",
			handle(async (p) => {
				const group = await store.directGroup(validId(p.botId), p.fresh === true);
				ctx.notifyChanged();
				return { group };
			}),
		);

		// Every thread of a group with its replies counted, who is in it and what state it is in.
		ctx.rpc(
			"threads",
			handle(async (p) => {
				const group = await requireGroup(p);
				const running = rooms.running(group.id);
				const roots = (running?.active ?? []).map((a) => a.threadRoot).filter((r): r is number => r !== undefined);
				return { threads: summarizeThreads(await store.allMessages(group.id), roots) };
			}),
		);

		// One thread in full (older than the window `get` returns, too).
		ctx.rpc(
			"thread",
			handle(async (p) => {
				const group = await requireGroup(p);
				const all = await store.allMessages(group.id);
				const root = rootOf(all, p.root);
				if (root === undefined) throw new InputError("no such thread");
				return { root, messages: scopeOf(all, root) };
			}),
		);

		// The group folder's front door: README.md, when there is one.
		ctx.rpc(
			"readme",
			handle(async (p) => {
				const group = await requireGroup(p);
				const text = await readFile(join(store.roomDir(group.id), "README.md"), "utf8").catch(() => "");
				return { text: text.slice(0, 20_000) };
			}),
		);

		// Every file in the group folder, newest first, with who changed it when a member reported it.
		ctx.rpc(
			"files",
			handle(async (p) => {
				const group = await requireGroup(p);
				return { files: filesWithAuthors(await listFiles(store.roomDir(group.id)), await store.allMessages(group.id)) };
			}),
		);

		const userActor: Actor = { kind: "user" };
		ctx.rpc(
			"task.create",
			handle(async (p) => {
				const group = await requireGroup(p);
				return { task: await collab.createTask(group.id, { title: p.title, goal: p.goal, assignee: p.assignee, reviewer: p.reviewer }, userActor) };
			}),
		);
		ctx.rpc(
			"task.update",
			handle(async (p) => {
				const group = await requireGroup(p);
				const r = await collab.updateTask(group.id, validId(p.taskId), (p.patch ?? {}) as Record<string, unknown>, userActor);
				if (!r.ok) throw new InputError(r.error);
				return { task: r.task };
			}),
		);
		ctx.rpc(
			"proposal.decide",
			handle(async (p) => {
				const group = await requireGroup(p);
				return { proposal: await collab.decide(group.id, validId(p.proposalId), p.allow === true) };
			}),
		);

		ctx.rpc(
			"bot.save",
			handle(async (p) => {
				const bot = await store.saveBot(p.bot);
				ctx.notifyChanged();
				return { bot };
			}),
		);

		ctx.rpc(
			"bot.remove",
			handle(async (p) => {
				await store.removeBot(validId(p.id));
				ctx.notifyChanged();
				return { ok: true };
			}),
		);

		ctx.tools.register({
			name: "group_history",
			label: "Group history",
			description: "Read earlier messages of the group chat you are in, in full. Filter by #seq range, speaker or keyword. Only works inside a group chat.",
			promptSnippet: "group_history: read full earlier messages of this group chat (by #seq, speaker, keyword)",
			annotations: { readOnlyHint: true },
			parameters: {
				type: "object",
				properties: {
					from: { type: "integer", description: "first #seq" },
					to: { type: "integer", description: "last #seq" },
					speaker: { type: "string", description: "member name, or 用户" },
					query: { type: "string", description: "keyword" },
					limit: { type: "integer", description: "messages to return (default 10, max 30)" },
				},
			},
			async execute(_id, p, _signal, _update, tc) {
				const at = tc.sessionId ? registry.get(tc.sessionId) : undefined;
				const reply = (text: string, isError = false) => ({ content: [{ type: "text" as const, text }], ...(isError ? { isError } : {}) });
				if (!at) return reply("这里不是群聊。", true);
				const [bots, all] = await Promise.all([store.bots(), store.allMessages(at.groupId)]);
				return reply(readHistory(all, bots, p ?? {}));
			},
		});

		/** The projects a group session may use right now (allowlist ∩ workspaces that still exist). */
		const projectsOf = async (group: Group) => groupProjects(await ctx.workspaces(), group.projects, store.roomsDir);
		const asText = (text: string, isError = false) => ({ content: [{ type: "text" as const, text }], ...(isError ? { isError } : {}) });
		/** Group, bot and usable projects for the calling session, or the refusal to hand back. */
		const caller = async (sessionId: string | undefined) => {
			const at = sessionId ? registry.get(sessionId) : undefined;
			if (!at) return { refuse: asText("这里不是群聊。", true) } as const;
			const [group, bots] = await Promise.all([store.group(at.groupId), store.bots()]);
			const bot = bots.find((b) => b.id === at.botId);
			if (!group || !bot) return { refuse: asText("这个群已经不存在了。", true) } as const;
			if (!group.projects?.length) return { refuse: asText("这个群没有授权任何项目。让用户在群设置里选择可用的项目。", true) } as const;
			const projects = await projectsOf(group);
			if (!projects.length) return { refuse: asText("授权的项目都已经从工作区移除了。", true) } as const;
			return { refuse: undefined, group, bot, projects, sessionId: sessionId as string } as const;
		};
		const noProject = (list: { name: string }[], q: unknown) => asText(`没有唯一匹配「${String(q ?? "")}」的项目。可用的项目：\n${list.map((w) => `- ${w.name}`).join("\n")}`, true);

		ctx.tools.register({
			name: "project_list",
			label: "Group projects",
			description: "List the workspace projects this group chat may read and send tasks to.",
			promptSnippet: "project_list: workspace projects this group may use",
			annotations: { readOnlyHint: true },
			parameters: { type: "object", properties: {} },
			async execute(_id, _p, _signal, _update, tc) {
				const c = await caller(tc.sessionId);
				if (c.refuse) return c.refuse;
				return asText(c.projects.map((w) => `- ${w.name}  (${w.path})`).join("\n"));
			},
		});

		ctx.tools.register({
			name: "project_read",
			label: "Read project",
			description: "Read a file or list a folder inside one of the group's workspace projects (path is relative to the project root; omit it for the root). Large files continue with offset.",
			promptSnippet: "project_read: read a file or folder of a workspace project (project, path, offset)",
			annotations: { readOnlyHint: true },
			parameters: {
				type: "object",
				properties: {
					project: { type: "string", description: "project name" },
					path: { type: "string", description: "file or folder, relative to the project root" },
					offset: { type: "integer", description: "character to continue from" },
				},
				required: ["project"],
			},
			async execute(_id, p, _signal, _update, tc) {
				const c = await caller(tc.sessionId);
				if (c.refuse) return c.refuse;
				const ws = pickProject(c.projects, p?.project);
				if (!ws) return noProject(c.projects, p?.project);
				const r = await readInProject(ws.path, { path: p?.path, offset: p?.offset });
				return asText(r.text, !r.ok);
			},
		});

		ctx.tools.register({
			name: "project_task",
			label: "Project task",
			description:
				"Send a task or question to the agent of one of the group's workspace projects and get its answer. The project agent cannot see this chat, so write the whole task. Read-only unless the group allows edits and access is \"edits\". Later tasks to the same project continue its session.",
			promptSnippet: "project_task: send a task/question to a workspace project's agent (project, task, access, fresh)",
			parameters: {
				type: "object",
				properties: {
					project: { type: "string", description: "project name" },
					task: { type: "string", description: "complete task or question, with every detail the project agent needs" },
					access: { type: "string", enum: ["readonly", "edits"], description: "default readonly; edits only when files must change" },
					title: { type: "string", description: "short name for the task" },
					fresh: { type: "boolean", description: "start a new session instead of continuing the previous one for this project" },
				},
				required: ["project", "task"],
			},
			async execute(_id, p, signal, _update, tc) {
				const c = await caller(tc.sessionId);
				if (c.refuse) return c.refuse;
				const ws = pickProject(c.projects, p?.project);
				if (!ws) return noProject(c.projects, p?.project);
				const task = typeof p?.task === "string" ? p.task.trim().slice(0, 6000) : "";
				if (!task) return asText("请写清楚要项目做什么。", true);
				const access = taskAccess(p?.access, effectiveAccess(c.group.access, c.bot.access));
				const downgraded = p?.access === "edits" && access !== "edits";
				const title = (typeof p?.title === "string" && p.title.trim() ? p.title.trim() : task.replace(/\s+/g, " ")).slice(0, 30);
				const saved = c.group.projectSessions?.[ws.id];
				const carryOn = !p?.fresh && saved && (await ctx.sessionExists(saved)) ? saved : undefined;
				await store.append(c.group.id, { from: { kind: "system" }, text: `${c.bot.name} 向项目「${ws.name}」派了任务（${access === "edits" ? "可改文件" : "只读"}）：${title}` });
				ctx.notifyChanged();
				let result;
				try {
					result = await ctx.runAgent({
						cwd: ws.path,
						prompt: task,
						name: `${c.group.name} · ${c.bot.name} 派活：${title}`,
						access,
						...(carryOn ? { sessionId: carryOn } : {}),
						// The host caps the run at what this bot's own session may do.
						parentSessionId: c.sessionId,
						signal,
						timeoutMs: 20 * 60_000,
						onStart: (sid) => void store.updateGroup(c.group.id, (g) => ({ ...g, projectSessions: { ...g.projectSessions, [ws.id]: sid } })).catch(() => undefined),
					});
				} catch (err) {
					const reason = err instanceof Error ? err.message : String(err);
					await store.append(c.group.id, { from: { kind: "system" }, text: `项目「${ws.name}」没能完成任务：${reason}`, status: "error" });
					ctx.notifyChanged();
					return asText(`项目没能运行：${reason}${carryOn ? "（它上一次的会话可能还在运行，可以稍后再试，或加 fresh=true 开新会话）" : ""}`, true);
				}
				const body = (result.text || "").trim();
				const ok = result.status === "success";
				const gist = body.replace(/\s+/g, " ").slice(0, 160);
				await store.append(c.group.id, {
					from: { kind: "system" },
					text: ok ? `项目「${ws.name}」完成了「${title}」：${gist}${body.length > 160 ? "…" : ""}` : `项目「${ws.name}」的任务「${title}」${result.status === "aborted" ? "被中止了" : "出错了"}${gist ? `：${gist}` : ""}`,
					sessionId: result.sessionId,
					...(ok ? {} : { status: "error" as const }),
				});
				ctx.notifyChanged();
				const note = downgraded ? "（群权限不允许改文件，这次是只读运行；需要改动请让用户在群设置里把权限改成「可改文件」。）\n\n" : "";
				const refused = result.blocked?.length ? `

（有 ${result.blocked.length} 个操作因权限被拒绝：${[...new Set(result.blocked.map((b) => b.tool))].join("、")}）` : "";
				const out = body.length > 12_000 ? `${body.slice(0, 12_000)}
…（回答过长，已截断）` : body;
				return asText(`${note}${out || "（项目没有给出文字回答）"}${refused}`, !ok);
			},
		});

		/** The group and member behind a calling session, for tools that work on the group itself. */
		const member = async (sessionId: string | undefined) => {
			const at = sessionId ? registry.get(sessionId) : undefined;
			if (!at) return { refuse: asText("这里不是群聊。", true) } as const;
			const [group, bots] = await Promise.all([store.group(at.groupId), store.bots()]);
			const bot = bots.find((b) => b.id === at.botId);
			if (!group || !bot) return { refuse: asText("这个群已经不存在了。", true) } as const;
			if (group.kind === "direct") return { refuse: asText("私聊里没有这个功能。", true) } as const;
			return { refuse: undefined, group, bots, bot } as const;
		};
		const nameIn = (bots: { id: string; name: string }[], id: string | undefined) => (id ? (bots.find((b) => b.id === id)?.name ?? "已移出") : "无人");
		const describeTask = (t: { id: string; title: string; status: keyof typeof STATUS_LABEL; assignee?: string; reviewer?: Actor; goal: string; outputs: string[]; note?: string }, bots: { id: string; name: string }[]) => {
			const reviewer = t.reviewer ? (t.reviewer.kind === "user" ? "用户" : nameIn(bots, t.reviewer.botId)) : "无";
			return `- [${t.id}] ${t.title}（${STATUS_LABEL[t.status]}；负责：${nameIn(bots, t.assignee)}；审核：${reviewer}）${t.goal ? ` 完成标准：${t.goal}` : ""}${t.outputs.length ? ` 产出：${t.outputs.join("、")}` : ""}${t.note ? ` 备注：${t.note}` : ""}`;
		};
		const guard = async <T>(fn: () => Promise<T>) => {
			try {
				return await fn();
			} catch (err) {
				if (err instanceof InputError) return asText(err.message, true);
				throw err;
			}
		};

		ctx.tools.register({
			name: "task_list",
			label: "Group tasks",
			description: "List the tasks of the group chat you are in: who has what, and where each stands.",
			promptSnippet: "task_list: tasks of this group (id, status, assignee, reviewer)",
			annotations: { readOnlyHint: true },
			parameters: { type: "object", properties: {} },
			async execute(_id, _p, _signal, _update, tc) {
				const m = await member(tc.sessionId);
				if (m.refuse) return m.refuse;
				const list = await tasks.list(m.group.id);
				return asText(list.length ? list.map((t) => describeTask(t, m.bots)).join(String.fromCharCode(10)) : "这个群还没有任务。");
			},
		});

		ctx.tools.register({
			name: "task_create",
			label: "Create task",
			description: "Open a task in the group and post its card. The assignee is woken to start. Use it to hand real work to a member; a short question is better asked with @.",
			promptSnippet: "task_create: give a member a task (title, goal, assignee, reviewer)",
			parameters: {
				type: "object",
				properties: {
					title: { type: "string", description: "what to do, one line" },
					goal: { type: "string", description: "what done looks like" },
					assignee: { type: "string", description: "member name; leave out to leave it open for anyone to take" },
					reviewer: { type: "string", description: "member name or 用户; only the reviewer can mark it done" },
				},
				required: ["title"],
			},
			async execute(_id, p, _signal, _update, tc) {
				const m = await member(tc.sessionId);
				if (m.refuse) return m.refuse;
				return guard(async () => {
					const assignee = p?.assignee ? resolveMember(p.assignee, m.group, m.bots) : undefined;
					if (p?.assignee && (!assignee || assignee === "user")) throw new InputError(`群里没有叫「${String(p.assignee)}」的成员。`);
					const reviewer = p?.reviewer ? resolveMember(p.reviewer, m.group, m.bots) : undefined;
					if (p?.reviewer && !reviewer) throw new InputError(`群里没有叫「${String(p.reviewer)}」的成员。`);
					const t = await collab.createTask(m.group.id, { title: p?.title, goal: p?.goal, assignee, reviewer }, { kind: "bot", botId: m.bot.id });
					return asText(`任务已建（id ${t.id}），任务卡已发到群里${t.assignee ? "，负责人会被唤起，你不用再 @ 他" : "，没有指定负责人，任何成员都可以认领"}。`);
				});
			},
		});

		ctx.tools.register({
			name: "task_update",
			label: "Update task",
			description: `Change a task: status (${TASK_STATUSES.join(" / ")}), a hand-off note (what is done, what is left, where the outputs are), outputs (files or links), result, assignee (take an open task by naming yourself). A task with a reviewer is marked done by the reviewer alone: set it to review instead.`,
			promptSnippet: "task_update: change a task's status, note, outputs, assignee (id, status, note, outputs, result, assignee)",
			parameters: {
				type: "object",
				properties: {
					id: { type: "string", description: "task id from task_list" },
					status: { type: "string", enum: [...TASK_STATUSES] },
					note: { type: "string", description: "hand-off note, or why it is blocked" },
					outputs: { type: "array", items: { type: "string" }, description: "files or links produced" },
					result: { type: "string", description: "what came of it" },
					assignee: { type: "string", description: "member name, to hand it over or take it" },
				},
				required: ["id"],
			},
			async execute(_id, p, _signal, _update, tc) {
				const m = await member(tc.sessionId);
				if (m.refuse) return m.refuse;
				return guard(async () => {
					const assignee = p?.assignee === undefined ? undefined : resolveMember(p.assignee, m.group, m.bots);
					if (p?.assignee !== undefined && (!assignee || assignee === "user")) throw new InputError(`群里没有叫「${String(p.assignee)}」的成员。`);
					const r = await collab.updateTask(m.group.id, String(p?.id ?? ""), { status: p?.status, note: p?.note, outputs: p?.outputs, result: p?.result, ...(assignee ? { assignee } : {}) }, { kind: "bot", botId: m.bot.id });
					return r.ok ? asText(`已更新：${describeTask(r.task, m.bots)}`) : asText(r.error, true);
				});
			},
		});

		ctx.tools.register({
			name: "member_propose",
			label: "Propose member",
			description: "Ask the user to add a new member to this group when a role is missing. Nothing is created until the user allows it on the card; you cannot add members yourself. Give the name, a one-line intro and the persona (how it works).",
			promptSnippet: "member_propose: propose a new group member for the user to approve (name, intro, persona, runtime)",
			parameters: {
				type: "object",
				properties: {
					name: { type: "string" },
					intro: { type: "string", description: "one line shown in the member list" },
					persona: { type: "string", description: "the new member's instructions" },
					runtime: { type: "string", enum: ["pi", "claude-code", "codex"] },
				},
				required: ["name", "persona"],
			},
			async execute(_id, p, _signal, _update, tc) {
				const m = await member(tc.sessionId);
				if (m.refuse) return m.refuse;
				return guard(async () => {
					const proposal = await collab.propose(m.group.id, m.bot.id, p ?? {});
					return asText(`已向用户提议添加「${proposal.name}」，等用户在卡片上批准。批准前它不存在，也不要 @ 它；你可以先继续手头的事。`);
				});
			},
		});

		ctx.context.provide(async (req) => {
			const at = req.sessionId ? registry.get(req.sessionId) : undefined;
			if (!at) return undefined;
			const [group, bots] = await Promise.all([store.group(at.groupId), store.bots()]);
			const bot = bots.find((b) => b.id === at.botId);
			if (!group || !bot) return undefined;
			return { static: { sections: { group_chat: groupSection({ group, bot, bots, roomDir: store.roomDir(group.id), modeBody: bot.modeId ? await modeBody(bot.modeId) : undefined, projects: (await projectsOf(group)).map((w) => w.name) }) } } };
		});
	},
});
