import type { ModelRef, RunAccess, ThinkingLevel } from "@bambao/protocol";

/** A member that can be added to groups: a name, a face and a persona, optionally pinned to a model. */
export interface Bot {
	id: string;
	name: string;
	/** One emoji or a short glyph shown as the avatar. */
	avatar: string;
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
	createdAt: number;
}

export type BotRuntime = "pi" | "claude-code" | "codex";

/** host: the first member answers and hands on by @; all: every member answers in turn. */
export type GroupMode = "host" | "all";

/** readonly: look only; edits: write files in the shared folder; full: also run commands (no limits). */
export type GroupAccess = RunAccess;

export interface Group {
	id: string;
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
	/** botId -> the session that bot keeps for this group. */
	sessions: Record<string, string>;
	/** botId -> seq of the last group message that bot has been shown. */
	cursor: Record<string, number>;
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
	/** The bot's session for this turn, so the UI can open it and show the tool calls. */
	sessionId?: string;
	status?: "error" | "aborted";
}

/** What the group is doing right now; null when idle. */
export interface ActiveTurn {
	botId: string;
	startedAt: number;
	/** The reply being written right now (not saved until the turn ends). */
	draft?: { text: string; tool?: string };
}

export interface RunningState extends ActiveTurn {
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
}

export const DEFAULT_MAX_HOPS = 12;
export const MAX_HOPS_LIMIT = 20;
export const DEFAULT_CONCURRENCY = 3;
/** Relevance 0-10: at or below this a member sits out round-table waves unless called on. */
export const QUIET_RELEVANCE = 2;
export const DEFAULT_RELEVANCE = 5;
/** Host mode: members at or above this may add a word after the host speaks (once per round). */
export const CHIME_RELEVANCE = 9;
export const MAX_CONCURRENCY = 6;
export const MAX_MESSAGES = 2000;
export const MAX_TEXT = 8000;
