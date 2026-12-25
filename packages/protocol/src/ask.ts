// 问一下 (/btw): a side thread next to a conversation, run by its own small agent. Questions are answered from a snapshot of
// the conversation; the agent can look at the subagents and propose messages for the main agent or a subagent, which only
// leave after the user approves them. Nothing is written to the conversation itself.
// The host side lives in packages/core/src/ask/, the panel in apps/web/src/components/AskPanel.tsx.

import type { ModelRef, ThinkingLevel } from "./index.ts";

/** What the composer recognises as a question for the side thread instead of the conversation. */
export const ASK_COMMAND = "/btw";

/** How long a cleared thread can still be restored. */
export const ASK_UNDO_MS = 5_000;

/** Longest message a proposal may carry. */
export const ASK_PROPOSAL_MAX_CHARS = 4_000;
/** Proposals waiting for the user, at most, per conversation. */
export const ASK_PROPOSAL_MAX_PENDING = 5;

/** Who a proposed message is for. */
export type AskTarget = { kind: "main" } | { kind: "subagent"; id: string; agent?: string };

/** A message the side agent wants sent to another agent; it leaves only when the user approves it. */
export interface AskProposal {
	id: string;
	/** The question whose answer proposed it. */
	turnId: string;
	to: AskTarget;
	text: string;
	status: "pending" | "sent" | "rejected" | "failed";
	/** Why delivery failed. */
	error?: string;
	at: number;
}

/** Something the side agent looked at while answering, shown as one line under the answer. */
export interface AskAction {
	tool: string;
	/** What it did, in a few words (language of the app is applied by the panel from `tool`). */
	detail?: string;
}

export interface AskTurn {
	id: string;
	question: string;
	/** The answer so far; complete once `pending` is false. */
	answer: string;
	/** Messages of the conversation the answer was based on (its whole length at the time of the question). */
	basedOn: number;
	/** User and assistant messages among them, the count shown to the user. */
	basedOnTurns: number;
	/** `provider/model` that answered. */
	model?: string;
	/** Epoch ms when the question was asked. */
	at: number;
	/** What the agent looked at or proposed while answering. */
	actions?: AskAction[];
	/** Set when the answer failed or was stopped. */
	error?: string;
	/** True while the answer is still being written. */
	pending?: boolean;
}

/** Instructions and answers the side agent may give the main agent under one goal, unless the user sets another number. */
export const ASK_WATCH_DEFAULT_ROUNDS = 20;
export const ASK_WATCH_MAX_ROUNDS = 200;
export const ASK_WATCH_GOAL_MAX_CHARS = 4_000;
/** Lines of the supervision record that are kept. */
export const ASK_WATCH_LOG_MAX = 50;

export type AskWatchStatus = "active" | "paused" | "complete" | "blocked" | "limit";

export interface AskWatchEntry {
	at: number;
	kind: "instruct" | "answer" | "complete" | "blocked" | "note";
	text: string;
}

/** A goal handed to the side agent: it drives the main agent towards it without asking the user each time. */
export interface AskWatch {
	goal: string;
	status: AskWatchStatus;
	/** Instructions and answers given so far. */
	rounds: number;
	maxRounds: number;
	startedAt: number;
	/** Why it stopped, when it did. */
	note?: string;
	log: AskWatchEntry[];
	/** True while the side agent is working out what to do next. */
	thinking?: boolean;
}

export interface AskThread {
	turns: AskTurn[];
	watch?: AskWatch;
	/** Messages proposed to other agents, oldest first. */
	proposals?: AskProposal[];
	/** The model chosen for this thread; absent means the conversation's own (or the first gateway's). */
	model?: ModelRef;
	thinking?: ThinkingLevel;
}

export interface AskState extends AskThread {
	/** The model a new question would use, or absent when no model can be called directly (no gateway). */
	effectiveModel?: ModelRef;
	thinkingLevels?: ThinkingLevel[];
	effectiveThinking?: ThinkingLevel;
	/** The last save failed: the thread works but will not survive a restart. */
	unsaved?: boolean;
}

/** Parses `/btw question`; returns the question, or undefined when the text is not one. */
export function parseAskCommand(text: string): string | undefined {
	const t = text.trimStart();
	if (!t.startsWith(ASK_COMMAND)) return undefined;
	const rest = t.slice(ASK_COMMAND.length);
	if (rest && !/^\s/.test(rest)) return undefined;
	return rest.trim();
}
