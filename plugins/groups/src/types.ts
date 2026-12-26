import type { ModelRef, RunAccess, ThinkingLevel } from "@bambao/protocol";

/** A member that can be added to groups: a name, a face and a persona, optionally pinned to a model. */
export interface Bot {
	id: string;
	name: string;
	/** Avatar picture as a small data URL (png, jpeg or webp, cropped square by the client); without one the UI draws a monogram tile. */
	image?: string;
	/** Hue (0-359) of the monogram tile; unset means one derived from the name. */
	hue?: number;
	/** One line shown in member lists and told to the other members. */
	intro: string;
	/** The bot's own instructions (its system prompt section). */
	persona: string;
	/** Id of a saved agent mode (modes plugin) whose prompt is stacked under the persona. */
	modeId?: string;
	model?: ModelRef;
	/** Thinking effort (PI runtime only); unset means the session default. */
	thinking?: ThinkingLevel;
	/** Agent runtime behind this bot (default "pi"). Third-party agents get the persona in their prompt. */
	runtime?: BotRuntime;
	/** Came from a preset; the user may still edit or delete it. */
	preset?: string;
	/** Link to the bot market: `mine` when the user shared it, otherwise it was added from there at `version`. */
	market?: BotMarketLink;
	/** Outline of the drawn face (with `hue`); unset means one derived from the name. */
	shape?: BotShape;
	/** The persona split in three; `persona` is always these joined, so every runtime keeps reading one text. */
	parts?: PersonaParts;
	/** A market bot being tried out: kept out of the member library, read-only, removed when the trial ends. */
	trial?: boolean;
	/** What this member may do, capped by the group's own access; unset follows the group. */
	access?: BotAccess;
	createdAt: number;
}

/** What one member may do; the group's access is always the ceiling. */
export type BotAccess = "readonly" | "edits" | "full";

export const BOT_SHAPES = ["drop", "blob", "star", "flower", "loaf", "squircle"] as const;
export type BotShape = (typeof BOT_SHAPES)[number];

/** rules: lines never to cross; duty: what the bot owns; task: the current assignment (never shared). */
export interface PersonaParts {
	rules?: string;
	duty?: string;
	task?: string;
}

export interface BotMarketLink {
	id: string;
	version: number;
	mine: boolean;
}

export type BotRuntime = "pi" | "claude-code" | "codex";

/** host: the first member answers and hands on by @; all: every member answers in turn; mention: only @-ed members answer. */
export type GroupMode = "host" | "all" | "mention";

/** group: several members; direct: the user and one member (every message goes to it, no @ needed). */
export type GroupKind = "group" | "direct";

/** readonly: look only; edits: write files in the shared folder; full: also run commands (no limits). */
export type GroupAccess = RunAccess;

export interface Group {
	id: string;
	/** Missing means "group". */
	kind?: GroupKind;
	/** Private chats only: the conversation's title (the first words of the first message unless renamed). */
	title?: string;
	name: string;
	topic: string;
	/** Bot ids in speaking order; the first one is the host. */
	members: string[];
	mode: GroupMode;
	access: GroupAccess;
	/** Web search, page fetching and the built-in browser (default on). */
	network?: boolean;
	/** Tools from connected MCP servers (default off). */
	mcp?: boolean;
	/** Workspace ids the members may read and send tasks to (default none). */
	projects?: string[];
	/** Workspace id -> the session the group keeps for tasks sent to that project, so follow-ups carry on in it. */
	projectSessions?: Record<string, string>;
	/** Most bot turns one user message may set off. */
	maxHops: number;
	/** Bots allowed to answer at the same time (default 3; 1 means one after another). */
	concurrency?: number;
	/** botId -> how relevant the current topic is to that member (0-10), rated by the host; drives how eagerly it speaks. */
	relevance?: Record<string, number>;
	/** Hidden from the main list; messages and folder are kept. */
	archived?: boolean;
	/** botId -> the session that bot keeps for the main stream of this group. */
	sessions: Record<string, string>;
	/** botId -> seq of the last main-stream message that bot has been shown. */
	cursor: Record<string, number>;
	/** Thread root seq -> botId -> the session that bot keeps for that thread. */
	threadSessions?: Record<string, Record<string, string>>;
	/** Thread root seq -> botId -> seq of the last message of that thread the bot has been shown. */
	threadCursor?: Record<string, Record<string, number>>;
	createdAt: number;
	updatedAt: number;
}

export type Speaker = { kind: "user" } | { kind: "bot"; botId: string } | { kind: "system" };

export interface GroupMessage {
	id: string;
	/** Increases by one per message within a group. */
	seq: number;
	at: number;
	from: Speaker;
	text: string;
	/** One line other members see instead of the full text; never shown to the user. */
	summary?: string;
	/** Bot ids this message addressed. */
	mentions?: string[];
	/** Seq of the root message of the thread this message belongs to; missing for main-stream messages (a root has none). Written once. */
	threadRoot?: number;
	/** Files the member wrote or changed in the group folder during this turn (only when it worked alone). */
	files?: string[];
	/** The task this message is the card of. */
	taskId?: string;
	/** The new-member proposal this message is the approval card of. */
	proposalId?: string;
	/** The bot's session for this turn, so the UI can open it and show the tool calls. */
	sessionId?: string;
	status?: "error" | "aborted";
	/** On a system notice: a member's actions the group's access level refused, and the level that would allow them. */
	blocked?: BlockedNotice;
}

export interface BlockedNotice {
	botId: string;
	/** Distinct tool names that were refused. */
	tools: string[];
	/** The access level that would have let them run. */
	need: "edits" | "full";
}

/** What the group is doing right now; null when idle. */
export interface ActiveTurn {
	botId: string;
	startedAt: number;
	/** The thread this turn belongs to; missing for the main stream. */
	threadRoot?: number;
	/** The reply being written right now (not saved until the turn ends). */
	draft?: { text: string; tool?: string };
}

export interface RunningState extends ActiveTurn {
	/** True while nobody is writing yet: the round is starting up or between two members. */
	pending?: boolean;
	/** Bots still waiting for their turn in this round. */
	queue: string[];
	/** Every bot talking right now (the first one is also botId/draft above); more than one when the group runs in parallel. */
	active: ActiveTurn[];
}

export interface GroupTemplate {
	id: string;
	name: string;
	topic: string;
	/** Preset ids, host first. */
	presets: string[];
	mode: GroupMode;
	/** The new group's access; unset keeps read-only. */
	access?: GroupAccess;
}

export const DEFAULT_MAX_HOPS = 30;
export const MAX_HOPS_LIMIT = 50;
export const DEFAULT_CONCURRENCY = 3;
/** Relevance 0-10: at or below this a member sits out round-table waves unless called on. */
export const QUIET_RELEVANCE = 2;
export const DEFAULT_RELEVANCE = 5;
/** Host mode: members at or above this may add a word after the host speaks (once per round). */
export const CHIME_RELEVANCE = 9;
export const MAX_CONCURRENCY = 6;
export const MAX_MESSAGES = 2000;
export const MAX_TEXT = 8000;
