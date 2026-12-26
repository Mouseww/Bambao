import type { AgentRunOptions, AgentRunResult } from "@bambao/plugin-sdk";
import { CHIME_RELEVANCE, DEFAULT_CONCURRENCY, MAX_CONCURRENCY, type ActiveTurn, type BlockedNotice, type Bot, type Group, type GroupMessage, type RunningState } from "./types.ts";
import { changedFiles, MAX_LISTED } from "./files.ts";
import { effectiveAccess } from "./store.ts";
import { cursorOf, followUpTarget, scopeOf, sessionOf, withBookkeeping } from "./threads.ts";
import { cleanReply, extendQueue, extractSummary, eagerMembers, groupSection, handoffs, isPass, memberMentions, parseRelevance, planRound, relevancePrompt, turnPrompt } from "./turns.ts";

/** Draft updates reach clients at most this often. */
const DRAFT_THROTTLE_MS = 150;

/** Tool names the "network" switch opens up under a read-only group (canonical names, as the permission gate sees them). */
export const NETWORK_TOOLS = ["web_search", "web_fetch", "browser_fetch", "browser_navigate", "browser_snapshot", "browser_screenshot", "browser_wait", "browser_tabs"];

/** Tools a group lets its bots use beyond its access level. */
export const PROJECT_TOOLS = ["project_list", "project_read", "project_task"];

/** Tools for working together: tasks and proposing members. They only touch the group's own records, so even a read-only group has them. */
export const COLLAB_TOOLS = ["task_list", "task_create", "task_update", "member_propose"];

export function allowedTools(group: Pick<Group, "network" | "mcp" | "projects" | "kind">): string[] {
	return [...(group.network === false ? [] : NETWORK_TOOLS), ...(group.mcp ? ["mcp__*"] : []), ...(group.projects?.length ? PROJECT_TOOLS : []), ...(group.kind === "direct" ? [] : COLLAB_TOOLS)];
}

const NEED_LABEL: Record<BlockedNotice["need"], string> = { edits: "可改文件", full: "完全访问" };

/** The system notice for refused actions: plain words for the record, and the structured part the UI turns into a card. */
export function blockedNotice(bot: Pick<Bot, "id" | "name" | "access">, calls: readonly { tool: string; reason: string }[]): Omit<GroupMessage, "id" | "seq" | "at"> {
	const tools = [...new Set(calls.map((b) => b.tool))];
	// The permission gate words every refusal that only full access lifts as `needs "full"`; the rest only need edits.
	const need: BlockedNotice["need"] = calls.some((b) => b.reason.includes('"full"')) ? "full" : "edits";
	const own = bot.access !== undefined && effectiveAccess(need, bot.access) !== need;
	return {
		from: { kind: "system" },
		text: own
			? `${bot.name} 有 ${calls.length} 个操作因为这个成员自己的权限不够被拒绝（${tools.join("、")}）。需要的话在成员编辑里改成「${NEED_LABEL[need]}」。`
			: `${bot.name} 有 ${calls.length} 个操作因为群权限不够被拒绝（${tools.join("、")}）。需要的话把群权限改成「${NEED_LABEL[need]}」。`,
		blocked: { botId: bot.id, tools, need },
	};
}

/** One bot turn may take this long before it is stopped. */
export const TURN_TIMEOUT_MS = 10 * 60_000;
const RATE_TIMEOUT_MS = 2 * 60_000;

export interface RoomDeps {
	group(id: string): Promise<Group | undefined>;
	updateGroup(id: string, fn: (g: Group) => Group): Promise<Group | undefined>;
	bots(): Promise<Bot[]>;
	/** Prompt text of a saved agent mode; empty when it is gone. */
	modeBody?(id: string): Promise<string>;
	messages(id: string): Promise<GroupMessage[]>;
	append(id: string, msg: Omit<GroupMessage, "id" | "seq" | "at">): Promise<GroupMessage>;
	run(options: AgentRunOptions): Promise<AgentRunResult>;
	/** One-off run in which the host rates members' topic relevance. Without it, nobody is rated. */
	rate?(options: AgentRunOptions): Promise<AgentRunResult>;
	sessionExists(sessionId: string): Promise<boolean>;
	roomDir(id: string): string;
	/** The files in a group's folder right now (path -> fingerprint); without it, changed files are not reported. */
	snapshot?(id: string): Promise<Record<string, string>>;
	/** A bot session now belongs to a group (before its run asks for context). */
	register(sessionId: string, groupId: string, botId: string): void;
	changed(): void;
	log(message: string): void;
	now(): number;
}

export interface SendOptions {
	/** Reply inside the thread of this root message (a seq; must be a root). */
	threadRoot?: number;
	/** Post for the people only: nobody is woken, not even by an @. */
	peopleOnly?: boolean;
	/** The message is the card of this task. */
	taskId?: string;
	/** Members to wake whatever the text says (a task's assignee). */
	wake?: string[];
}

export interface Rooms {
	/** Post the user's message; the bots answer in the background. */
	send(groupId: string, text: string, opts?: SendOptions): Promise<GroupMessage>;
	/** A member posts a message (a task card, a hand-off) that wakes `wake`; the round runs after the current one. */
	assign(groupId: string, botId: string, text: string, opts: { wake?: string[]; taskId?: string }): Promise<GroupMessage>;
	/**
	 * Run a round again for a user message already in the group, without posting anything: the retry of a failed or
	 * refused reply. With `botId` only that member is woken; otherwise whoever the message woke the first time.
	 */
	rerun(groupId: string, seq: number, botId?: string): Promise<boolean>;
	/** Stop the current turn and drop every round still waiting. */
	stop(groupId: string): boolean;
	running(groupId: string): RunningState | null;
	/** Resolves when the group has nothing left to do (tests, shutdown). */
	idle(groupId: string): Promise<void>;
	stopAll(): void;
}

interface Live {
	ctrl: AbortController;
	startedAt: number;
	/** The thread this round runs in; undefined for the main stream. */
	threadRoot?: number;
	/** Turns in progress, in start order. */
	active: ActiveTurn[];
	queue: string[];
}

/** How many bots may answer at once in this group. */
export function concurrencyOf(group: Pick<Group, "concurrency">): number {
	const n = group.concurrency;
	return Number.isInteger(n) ? Math.min(MAX_CONCURRENCY, Math.max(1, n as number)) : DEFAULT_CONCURRENCY;
}

function stateOf(l: Live): RunningState | null {
	const first = l.active[0];
	// Nobody is writing yet (the round is starting up or waiting for the next member): still running, so the page can say so at once.
	if (!first) return { botId: "", startedAt: l.startedAt, ...(l.threadRoot !== undefined ? { threadRoot: l.threadRoot } : {}), queue: l.queue, active: [], pending: true };
	return { botId: first.botId, startedAt: first.startedAt, ...(l.threadRoot !== undefined ? { threadRoot: l.threadRoot } : {}), ...(first.draft ? { draft: first.draft } : {}), queue: l.queue, active: l.active.map((a) => ({ ...a })) };
}

export function createRooms(deps: RoomDeps): Rooms {
	const chains = new Map<string, Promise<void>>();
	const live = new Map<string, Live>();
	/** Bumped by stop(): rounds queued before it are dropped. */
	const generation = new Map<string, number>();

	/** The host rates how relevant the topic is to every member (needs two or more); a failure keeps the old scores. */
	const rate = async (groupId: string, signal: AbortSignal): Promise<void> => {
		if (!deps.rate) return;
		const group = await deps.group(groupId);
		if (!group || group.members.length < 2) return;
		const bots = await deps.bots();
		const members = group.members.map((id) => bots.find((b) => b.id === id)).filter((b): b is Bot => Boolean(b));
		const hostBot = members[0];
		if (!hostBot || members.length < 2) return;
		const runtime = hostBot.runtime ?? "pi";
		try {
			const recent = await deps.messages(groupId);
			const r = await deps.rate({
				cwd: deps.roomDir(groupId),
				prompt: relevancePrompt(group, members, recent, bots),
				name: `${group.name} · 话题相关度`,
				access: "readonly",
				allowTools: [],
				...(hostBot.model && runtime === "pi" ? { model: hostBot.model } : {}),
				...(hostBot.thinking && runtime === "pi" ? { thinking: hostBot.thinking } : {}),
				...(runtime !== "pi" ? { runtime } : {}),
				timeoutMs: RATE_TIMEOUT_MS,
				signal,
			});
			if (r.status !== "success") return;
			const scores = parseRelevance(r.text, members, group.relevance);
			if (!scores) return;
			if (await deps.group(groupId)) await deps.updateGroup(groupId, (g) => ({ ...g, relevance: scores }));
			deps.changed();
		} catch (err) {
			deps.log(`group ${groupId}: rating failed: ${err instanceof Error ? err.message : String(err)}`);
		}
	};

	/** One bot's turn. Returns its reply text when it said something, else null. */
	const turn = async (groupId: string, bot: Bot, calledBy: string | undefined, signal: AbortSignal, wrapUp?: string[], out: { pass?: boolean } = {}, root?: number, solo?: { atStart: boolean; stillAlone: () => boolean }): Promise<string | null> => {
		const group = await deps.group(groupId);
		if (!group) return null;
		/** Everything this turn writes lands in the thread it was called in. */
		const put = (m: Omit<GroupMessage, "id" | "seq" | "at">) => deps.append(groupId, root === undefined ? m : { ...m, threadRoot: root });
		const all = scopeOf(await deps.messages(groupId), root);
		const saved = sessionOf(group, root, bot.id);
		const alive = saved ? await deps.sessionExists(saved) : false;
		// A session that is gone (deleted by hand) starts over with the recent history instead of only the new part.
		const fresh = alive ? all.filter((m) => m.seq > cursorOf(group, root, bot.id)) : all;
		const lastSeq = all[all.length - 1]?.seq ?? 0;
		const bots = await deps.bots();
		const base0 = turnPrompt({ group, bot, fresh, bots, calledBy, wrapUp, relevance: group.relevance?.[bot.id], rebuilt: !alive, total: all.length, ...(root !== undefined ? { thread: root } : {}) });
		const runtime = bot.runtime ?? "pi";
		// PI sessions get the persona through the context provider; other agents get it in the first prompt.
		const prompt = runtime !== "pi" && !alive ? `${groupSection({ group, bot, bots, roomDir: deps.roomDir(groupId), modeBody: bot.modeId ? await deps.modeBody?.(bot.modeId) : undefined })}

---

${base0}` : base0;

		// What the bot changed in the folder, when nobody else was working at the same time (otherwise it cannot be told apart).
		const before = solo?.atStart && deps.snapshot ? await deps.snapshot(groupId).catch(() => undefined) : undefined;
		let draft = "";
		let tool: string | undefined;
		let lastPush = 0;
		const push = (force = false) => {
			const t = deps.now();
			if (!force && t - lastPush < DRAFT_THROTTLE_MS) return;
			lastPush = t;
			const a = live.get(groupId)?.active.find((x) => x.botId === bot.id);
			if (a) a.draft = { text: draft, ...(tool ? { tool } : {}) };
			deps.changed();
		};

		let result: AgentRunResult;
		try {
			result = await deps.run({
				cwd: deps.roomDir(groupId),
				prompt,
				name: `${group.name} · ${bot.name}${root !== undefined ? ` · #${root}` : ""}`,
				access: effectiveAccess(group.access, bot.access),
				allowTools: allowedTools(group),
				...(alive && saved ? { sessionId: saved } : {}),
				...(bot.model && runtime === "pi" ? { model: bot.model } : {}),
				...(bot.thinking && runtime === "pi" ? { thinking: bot.thinking } : {}),
				...(!alive && runtime !== "pi" ? { runtime } : {}),
				onEvent: (e) => {
					if (e.type === "text_delta") draft += e.text;
					else tool = e.type === "tool_start" ? e.name : undefined;
					push();
				},
				timeoutMs: TURN_TIMEOUT_MS,
				signal,
				onStart: (sid) => deps.register(sid, groupId, bot.id),
			});
		} catch (err) {
			// Typically the bot's session is busy because the user opened it and is talking to it directly.
			const reason = err instanceof Error ? err.message : String(err);
			deps.log(`group ${groupId}: ${bot.name} could not run: ${reason}`);
			await put({ from: { kind: "system" }, text: `${bot.name} 没能发言：${reason}`, status: "error" });
			return null;
		}

		// The group may have been deleted while the bot was talking: drop the reply instead of recreating its files.
		if (!(await deps.group(groupId))) return null;
		// Bookkeeping must not cost the reply: if the group file cannot be written right now, the turn still goes on.
		await deps
			.updateGroup(groupId, (g) => withBookkeeping(g, root, bot.id, result.sessionId, lastSeq))
			.catch((err) => deps.log(`group ${groupId}: could not save ${bot.name}'s session: ${err instanceof Error ? err.message : String(err)}`));

		const text = cleanReply(result.text || draft, bot.name);
		const base = { from: { kind: "bot" as const, botId: bot.id }, sessionId: result.sessionId };
		if (result.status === "aborted") {
			if (text && !isPass(text)) await put({ ...base, text, status: "aborted" });
			return null;
		}
		if (result.status === "error") {
			await put({ ...base, text: text || `出错了：${result.error ?? "未知错误"}`, status: "error" });
			return null;
		}
		if (result.blocked?.length) await put(blockedNotice(bot, result.blocked));
		if (isPass(text)) {
			out.pass = true;
			return null;
		}
		const mentions = handoffs(text, bot.id, group, bots);
		const split = extractSummary(text);
		const files = before && solo?.stillAlone() && deps.snapshot ? changedFiles(before, await deps.snapshot(groupId).catch(() => before)).slice(0, MAX_LISTED) : [];
		await put({ ...base, text: split.text, ...(split.summary ? { summary: split.summary } : {}), ...(mentions.length ? { mentions } : {}), ...(files.length ? { files } : {}) });
		return split.text;
	};

	const round = async (groupId: string, message: GroupMessage, gen: number): Promise<void> => {
		if ((generation.get(groupId) ?? 0) !== gen) return;
		const ctrl = new AbortController();
		const root = message.threadRoot;
		const l: Live = { ctrl, startedAt: Date.now(), active: [], queue: [], ...(root !== undefined ? { threadRoot: root } : {}) };
		live.set(groupId, l);
		const put = (m: Omit<GroupMessage, "id" | "seq" | "at">) => deps.append(groupId, root === undefined ? m : { ...m, threadRoot: root });
		/** Rating only matters when members compete for the floor; private chats, @-only groups and threads skip it. */
		const rated = (g: Group | undefined) => Boolean(g) && root === undefined && g?.kind !== "direct" && g?.mode !== "mention";
		try {
			// First message of a conversation: the host sizes everyone up. In host mode it runs beside the first reply rather than in
			// front of it (a one-off model run can take a long time); scores reach the prompts of later turns.
			const first = await deps.group(groupId);
			let sizingUp: Promise<void> = Promise.resolve();
			if (rated(first) && !first?.relevance) {
				sizingUp = rate(groupId, ctrl.signal);
				// The round table picks who is woken by these scores, so it has to wait; the host leads either way.
				if (first?.mode === "all") await sizingUp;
			}
			const group = await deps.group(groupId);
			if (!group || ctrl.signal.aborted) return;
			const bots = await deps.bots();
			let queue = planRound(group, message.text, bots, message.mentions);
			const asker = message.from.kind === "bot" ? (bots.find((b) => b.id === (message.from as { botId: string }).botId)?.name ?? "成员") : "用户";
			const calledBy = new Map<string, string>((message.mentions ?? []).map((id) => [id, asker]));
			const userPicked = (message.mentions ?? []).length > 0;
			let hops = 0;
			let capped = false;
			/** Round table: what each member has been shown this round, and how often each has spoken. */
			const seen: Record<string, number> = {};
			const spoken: Record<string, number> = {};
			let lastSeq = message.seq;
			/** Round table, event-driven: whoever wants to speak given what they have not yet seen (replaces the queue). */
			const refill = async (current: Group): Promise<void> => {
				if (current.mode !== "all") return;
				const msgs = scopeOf(await deps.messages(groupId), root);
				lastSeq = msgs[msgs.length - 1]?.seq ?? lastSeq;
				const scopedGroup = root === undefined ? current : { ...current, cursor: Object.fromEntries(current.members.map((id) => [id, cursorOf(current, root, id)])) };
				const picks = eagerMembers({ group: scopedGroup, messages: msgs, bots: await deps.bots(), roundSeq: message.seq, seen, spoken, busy: l.active.map((a) => a.botId) });
				for (const p of picks) if (p.calledBy) calledBy.set(p.id, p.calledBy);
				queue = picks.map((p) => p.id);
			};
			/** Host mode: members who answered without calling on anyone; the host gets the floor back once everything has settled. */
			let owed: string[] = [];
			/** The names the host is asked to wrap up for on its next turn. */
			let wrapNames: string[] | undefined;
			/** Host mode: members who already chimed in this round. */
			const chimed = new Set<string>();
			/** Host mode: the host has spoken in this round (then it also gets the floor back when the user @-ed it). */
			let hostSpoke = false;
			const running = new Set<Promise<void>>();

			const launch = (bot: Bot, current: Group): void => {
				const entry: ActiveTurn = { botId: bot.id, startedAt: deps.now(), ...(root !== undefined ? { threadRoot: root } : {}) };
				l.active.push(entry);
				l.queue = queue;
				deps.changed();
				hops++;
				seen[bot.id] = lastSeq;
				const wrapUp = bot.id === current.members[0] ? wrapNames : undefined;
				if (wrapUp) wrapNames = undefined;
				const p: Promise<void> = (async () => {
					let reply: string | null = null;
					const out: { pass?: boolean } = {};
					try {
						reply = await turn(groupId, bot, calledBy.get(bot.id), ctrl.signal, wrapUp, out, root, { atStart: l.active.length === 1, stillAlone: () => l.active.length <= 1 });
					} catch (err) {
						deps.log(`group ${groupId}: ${bot.name} failed: ${err instanceof Error ? err.message : String(err)}`);
					}
					l.active = l.active.filter((x) => x !== entry);
					// Staying quiet costs nothing: only turns that said something (or failed) use up the round's hops.
					if (out.pass) hops--;
					if (!reply || ctrl.signal.aborted) return;
					spoken[bot.id] = (spoken[bot.id] ?? 0) + 1;
					const next = handoffs(reply, bot.id, current, await deps.bots());
					for (const id of next) if (!queue.includes(id)) calledBy.set(id, bot.name);
					// Round table: hand-offs are picked up by refill from the message's mentions.
					if (current.mode !== "all") queue = extendQueue(queue, next);
					const host = current.members[0];
					// Host mode: the host sets the pace; members who rate the topic very high may add a word once (unless the user picked someone).
					if (current.mode === "host" && bot.id === host && !userPicked) {
						for (const id of current.members) {
							if (id === host || chimed.has(id) || queue.includes(id) || l.active.some((a) => a.botId === id)) continue;
							if ((current.relevance?.[id] ?? 0) < CHIME_RELEVANCE) continue;
							chimed.add(id);
							queue.push(id);
						}
					}
					if (bot.id === host) {
						owed = [];
						hostSpoke = true;
					} else if (current.mode === "host" && (!userPicked || hostSpoke) && host && !next.length && !owed.includes(bot.name)) owed.push(bot.name);
				})().finally(() => {
					running.delete(p);
				});
				running.add(p);
			};

			while (!ctrl.signal.aborted) {
				const current = (await deps.group(groupId)) ?? group;
				const limit = concurrencyOf(current);
				// Fill free slots. A bot already talking waits for its own turn to end (one session, one run at a time).
				let started = false;
				await refill(current);
				while (queue.length && running.size < limit && !ctrl.signal.aborted) {
					if (hops >= current.maxHops) {
						if (!capped) await put({ from: { kind: "system" }, text: `这一轮已经发言 ${hops} 次，先停在这里。想继续就再发一条消息。` });
						capped = true;
						queue = [];
						break;
					}
					const at = queue.findIndex((id) => !l.active.some((a) => a.botId === id));
					if (at < 0) break;
					const botId = queue[at] as string;
					queue = queue.filter((_, i) => i !== at);
					const bot = (await deps.bots()).find((b) => b.id === botId);
					if (!bot || !current.members.includes(bot.id)) continue;
					launch(bot, current);
					started = true;
					await refill(current);
				}
				l.queue = queue;
				if (running.size) {
					await Promise.race(running);
					continue;
				}
				if (started || queue.length) continue;
				const host = current.members[0];
				if (owed.length && host && !capped) {
					wrapNames = owed;
					owed = [];
					queue = [host];
					continue;
				}
				break;
			}
			await Promise.allSettled(running);
			await sizingUp;
			// After every round the host rates again, since the talk may have moved on.
			if (!ctrl.signal.aborted && rated(await deps.group(groupId))) await rate(groupId, ctrl.signal);
		} catch (err) {
			deps.log(`group ${groupId}: round failed: ${err instanceof Error ? err.message : String(err)}`);
		} finally {
			live.delete(groupId);
			deps.changed();
		}
	};

	const stop = (groupId: string): boolean => {
		generation.set(groupId, (generation.get(groupId) ?? 0) + 1);
		const l = live.get(groupId);
		if (!l) return false;
		l.ctrl.abort();
		return true;
	};

	/** Queue a round for a message already saved; rounds of one group run one after another. */
	const schedule = (groupId: string, message: GroupMessage): void => {
		const gen = generation.get(groupId) ?? 0;
		const next = (chains.get(groupId) ?? Promise.resolve()).then(() => round(groupId, message, gen));
		chains.set(groupId, next);
		void next.finally(() => {
			if (chains.get(groupId) === next) chains.delete(groupId);
		});
		deps.changed();
	};

	return {
		async send(groupId, text, opts = {}) {
			const group = await deps.group(groupId);
			if (!group) throw new Error("no such group");
			const bots = await deps.bots();
			const members = group.members.filter((id) => bots.some((b) => b.id === id));
			const found = memberMentions(text, members, bots);
			let mentions = found === "all" ? members : found;
			const root = opts.threadRoot;
			if (group.kind === "direct") mentions = members.slice(0, 1);
			// In a thread a reply without an @ carries on with the member who spoke last.
			else if (!mentions.length && root !== undefined) {
				const target = followUpTarget(scopeOf(await deps.messages(groupId), root), members);
				if (target) mentions = [target];
			}
			if (opts.wake?.length) mentions = [...new Set([...mentions, ...opts.wake.filter((id) => members.includes(id))])];
			const message = await deps.append(groupId, {
				from: { kind: "user" },
				text,
				...(mentions.length ? { mentions } : {}),
				...(root !== undefined ? { threadRoot: root } : {}),
				...(opts.taskId ? { taskId: opts.taskId } : {}),
			});
			if (opts.peopleOnly) {
				deps.changed();
				return message;
			}
			schedule(groupId, message);
			return message;
		},
		async assign(groupId, botId, text, opts) {
			const group = await deps.group(groupId);
			if (!group) throw new Error("no such group");
			const wake = (opts.wake ?? []).filter((id) => id !== botId && group.members.includes(id));
			const message = await deps.append(groupId, { from: { kind: "bot", botId }, text, ...(wake.length ? { mentions: wake } : {}), ...(opts.taskId ? { taskId: opts.taskId } : {}) });
			if (wake.length) schedule(groupId, message);
			else deps.changed();
			return message;
		},
		async rerun(groupId, seq, botId) {
			const group = await deps.group(groupId);
			if (!group) throw new Error("no such group");
			const ask = (await deps.messages(groupId)).find((m) => m.seq === seq && m.from.kind === "user");
			if (!ask) return false;
			const wake = botId && group.members.includes(botId) ? [botId] : undefined;
			// The stored message stays as it is; only this round is narrowed to the member being retried.
			schedule(groupId, wake ? { ...ask, mentions: wake } : ask);
			return true;
		},
		stop,
		running(groupId) {
			const l = live.get(groupId);
			return l ? stateOf(l) : null;
		},
		async idle(groupId) {
			while (chains.get(groupId)) await chains.get(groupId);
		},
		stopAll() {
			for (const id of [...live.keys()]) stop(id);
		},
	};
}
