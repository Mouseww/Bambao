import { useCallback, useEffect, useState } from "react";
import type { ModelRef, ThinkingLevel } from "@bambao/protocol";
import { onPluginChange, pluginCall } from "../../lib/store.ts";

/** Mirrors plugins/groups/src/types.ts; the plugin is the source of truth. */
export interface Bot {
	id: string;
	name: string;
	/** Picture as a small data URL; without one the UI draws a monogram tile. */
	image?: string;
	/** Hue (0-359) of the monogram tile. */
	hue?: number;
	intro: string;
	persona: string;
	modeId?: string;
	model?: ModelRef;
	thinking?: ThinkingLevel;
	runtime?: BotRuntime;
	preset?: string;
	/** Link to the bot market: `mine` when shared by this user, otherwise added from there. */
	market?: { id: string; version: number; mine: boolean };
	/** Outline of the drawn face; unset means one derived from the name. */
	shape?: BotShape;
	/** The persona in three parts; `persona` is always these joined. */
	parts?: PersonaParts;
	/** A market bot being tried out: not in the member library, read-only. */
	trial?: boolean;
	/** What this member may do, capped by the group's access; unset follows the group. */
	access?: GroupAccess;
	createdAt: number;
}

export { BOT_SHAPES, type BotShape, joinParts, type PersonaParts, sharedPersona } from "./shapes.ts";
import type { BotShape, PersonaParts } from "./shapes.ts";

export type BotRuntime = "pi" | "claude-code" | "codex";
export type GroupMode = "host" | "all" | "mention";
export type GroupKind = "group" | "direct";
export type GroupAccess = "readonly" | "edits" | "full";
export type Speaker = { kind: "user" } | { kind: "bot"; botId: string } | { kind: "system" };

export interface Group {
	id: string;
	kind?: GroupKind;
	/** Private chats: the conversation's title. */
	title?: string;
	name: string;
	topic: string;
	members: string[];
	mode: GroupMode;
	access: GroupAccess;
	network?: boolean;
	mcp?: boolean;
	maxHops: number;
	concurrency?: number;
	projects?: string[];
	archived?: boolean;
	sessions: Record<string, string>;
	createdAt: number;
	updatedAt: number;
}

export interface GroupSummary extends Group {
	last: { from: Speaker; text: string; at: number } | null;
	running: boolean;
}

export interface GroupMessage {
	id: string;
	seq: number;
	at: number;
	from: Speaker;
	text: string;
	/** The author's one-line summary of a long message. */
	summary?: string;
	mentions?: string[];
	/** Seq of the root message when this message is a reply inside a thread. */
	threadRoot?: number;
	taskId?: string;
	proposalId?: string;
	/** Files this member changed while writing the message. */
	files?: string[];
	sessionId?: string;
	status?: "error" | "aborted";
	/** On a system notice: actions the group's access refused, and the level that would allow them. */
	blocked?: { botId: string; tools: string[]; need: "edits" | "full" };
}

/** One file in the group folder. */
export interface GroupFile {
	path: string;
	size: number;
	mtime: number;
	/** The member that last reported changing it. */
	by?: string;
}

export type TaskStatus = "open" | "doing" | "blocked" | "review" | "done" | "cancelled";
export type Actor = { kind: "user" } | { kind: "bot"; botId: string };

export interface Task {
	id: string;
	title: string;
	goal: string;
	creator: Actor;
	assignee?: string;
	reviewer?: Actor;
	status: TaskStatus;
	outputs: string[];
	result?: string;
	note?: string;
	createdAt: number;
	updatedAt: number;
}

export interface Proposal {
	id: string;
	by: string;
	name: string;
	intro: string;
	persona: string;
	runtime?: BotRuntime;
	status: "pending" | "allowed" | "denied";
	botId?: string;
	createdAt: number;
}

export interface ThreadSummary {
	root: number;
	title: string;
	replyCount: number;
	lastAt: number;
	participants: string[];
	state: "running" | "ask" | "idle";
}

export interface ActiveTurn {
	botId: string;
	startedAt: number;
	threadRoot?: number;
	draft?: { text: string; tool?: string };
}

export interface RunningState extends ActiveTurn {
	/** True while nobody is writing yet: the round is starting up or between two members. */
	pending?: boolean;
	queue: string[];
	/** Everyone talking right now; several when the group runs in parallel. */
	active: ActiveTurn[];
}

export interface GroupTemplate {
	id: string;
	name: string;
	topic: string;
	presets: string[];
	mode: GroupMode;
}

export interface GroupsList {
	groups: GroupSummary[];
	bots: Bot[];
	templates: GroupTemplate[];
}

export interface GroupDetail {
	group: Group;
	messages: GroupMessage[];
	running: RunningState | null;
	dir: string;
	tasks: Task[];
	proposals: Proposal[];
}

export const PLUGIN = "groups";

export const groupsApi = {
	list: () => pluginCall<GroupsList>(PLUGIN, "list"),
	get: (id: string) => pluginCall<GroupDetail>(PLUGIN, "get", { id }),
	create: (input: { name?: string; topic?: string; members?: string[]; mode?: GroupMode; template?: string }) => pluginCall<{ group: Group }>(PLUGIN, "create", { ...input }),
	update: (id: string, patch: Partial<Pick<Group, "name" | "topic" | "members" | "mode" | "access" | "network" | "mcp" | "maxHops" | "concurrency" | "projects" | "archived" | "title">>) => pluginCall<{ group: Group }>(PLUGIN, "update", { id, ...patch }),
	remove: (id: string) => pluginCall<{ ok: boolean }>(PLUGIN, "remove", { id }),
	send: (id: string, text: string, opts: { threadRoot?: number; peopleOnly?: boolean } = {}) => pluginCall<{ message: GroupMessage }>(PLUGIN, "send", { id, text, ...opts }),
	rerun: (id: string, seq: number, botId?: string) => pluginCall<{ ok: boolean }>(PLUGIN, "rerun", { id, seq, ...(botId ? { botId } : {}) }),
	recall: (id: string, seq: number) => pluginCall<{ ok: boolean }>(PLUGIN, "message.recall", { id, seq }),
	direct: (botId: string, fresh = false) => pluginCall<{ group: Group }>(PLUGIN, "direct", { botId, ...(fresh ? { fresh } : {}) }),
	threads: (id: string) => pluginCall<{ threads: ThreadSummary[] }>(PLUGIN, "threads", { id }),
	thread: (id: string, root: number) => pluginCall<{ root: number; messages: GroupMessage[] }>(PLUGIN, "thread", { id, root }),
	readme: (id: string) => pluginCall<{ text: string }>(PLUGIN, "readme", { id }),
	files: (id: string) => pluginCall<{ files: GroupFile[] }>(PLUGIN, "files", { id }),
	createTask: (id: string, input: { title: string; goal?: string; assignee?: string; reviewer?: string }) => pluginCall<{ task: Task }>(PLUGIN, "task.create", { id, ...input }),
	updateTask: (id: string, taskId: string, patch: Partial<{ title: string; goal: string; assignee: string; reviewer: string; status: TaskStatus; note: string; result: string }>) => pluginCall<{ task: Task }>(PLUGIN, "task.update", { id, taskId, patch }),
	decideProposal: (id: string, proposalId: string, allow: boolean) => pluginCall<{ proposal: Proposal }>(PLUGIN, "proposal.decide", { id, proposalId, allow }),
	stop: (id: string) => pluginCall<{ ok: boolean }>(PLUGIN, "stop", { id }),
	clear: (id: string) => pluginCall<{ ok: boolean }>(PLUGIN, "clear", { id }),
	exportGroup: (id: string, format: "json" | "markdown") => pluginCall<{ filename: string; content: string }>(PLUGIN, "export", { id, format }),
	importGroup: (data: string) => pluginCall<{ group: Group }>(PLUGIN, "import", { data }),
	forward: (from: string, seq: number, to: string, respond: boolean) => pluginCall<{ message: GroupMessage }>(PLUGIN, "forward", { from, seq, to, respond }),
	/** `access: null` clears the member's own level; leaving it out keeps it. */
	saveBot: (bot: Partial<Omit<Bot, "access">> & { access?: GroupAccess | null }) => pluginCall<{ bot: Bot }>(PLUGIN, "bot.save", { bot }),
	removeBot: (id: string) => pluginCall<{ ok: boolean }>(PLUGIN, "bot.remove", { id }),
};

/** Fetches with `load` now and every time the groups plugin reports a change. */
export function useGroupsData<T>(load: () => Promise<T | undefined>, deps: readonly unknown[]): { data: T | undefined; reload: () => void } {
	const [data, setData] = useState<T | undefined>(undefined);
	// eslint-disable-next-line react-hooks/exhaustive-deps
	const run = useCallback(load, deps);
	const reload = useCallback(() => {
		void run().then((d) => d !== undefined && setData(d));
	}, [run]);
	useEffect(() => {
		let live = true;
		const fetch = () => void run().then((d) => live && d !== undefined && setData(d));
		fetch();
		const off = onPluginChange(PLUGIN, fetch);
		return () => {
			live = false;
			off();
		};
	}, [run]);
	return { data, reload };
}

export const botById = (bots: readonly Bot[], id: string): Bot | undefined => bots.find((b) => b.id === id);

/** Offers `content` to the user as a file download. */
export function downloadText(filename: string, content: string, type = "text/plain"): void {
	const url = URL.createObjectURL(new Blob([content], { type: `${type};charset=utf-8` }));
	const a = document.createElement("a");
	a.href = url;
	a.download = filename.replace(/[\/:*?"<>|]/g, "_");
	a.click();
	URL.revokeObjectURL(url);
}
