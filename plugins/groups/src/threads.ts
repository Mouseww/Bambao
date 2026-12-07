import type { Group, GroupMessage } from "./types.ts";

/**
 * Threads are not stored objects: a thread is "the root message plus every message whose `threadRoot` is its seq".
 * A reply names its root once, when it is written, and never changes it.
 */

/** Whether a message belongs to the stream `root` names; `undefined` is the main stream (replies are not in it). */
export function inScope(m: GroupMessage, root?: number): boolean {
	return root === undefined ? m.threadRoot === undefined : m.seq === root || m.threadRoot === root;
}

export const scopeOf = (messages: readonly GroupMessage[], root?: number): GroupMessage[] => messages.filter((m) => inScope(m, root));

/** The root a new reply to message `seq` belongs to: a reply to a reply goes to the same root. Undefined when there is no such message. */
export function rootOf(messages: readonly GroupMessage[], seq: unknown): number | undefined {
	const n = Number(seq);
	if (!Number.isInteger(n)) return undefined;
	const m = messages.find((x) => x.seq === n);
	return m ? (m.threadRoot ?? m.seq) : undefined;
}

export function sessionOf(group: Pick<Group, "sessions" | "threadSessions">, root: number | undefined, botId: string): string | undefined {
	return root === undefined ? group.sessions[botId] : group.threadSessions?.[String(root)]?.[botId];
}

export function cursorOf(group: Pick<Group, "cursor" | "threadCursor">, root: number | undefined, botId: string): number {
	return (root === undefined ? group.cursor[botId] : group.threadCursor?.[String(root)]?.[botId]) ?? 0;
}

/** The group after a bot's turn in `root`: the session it keeps there and the last message it has been shown. */
export function withBookkeeping(group: Group, root: number | undefined, botId: string, sessionId: string, cursor: number): Group {
	if (root === undefined) return { ...group, sessions: { ...group.sessions, [botId]: sessionId }, cursor: { ...group.cursor, [botId]: cursor } };
	const key = String(root);
	return {
		...group,
		threadSessions: { ...group.threadSessions, [key]: { ...group.threadSessions?.[key], [botId]: sessionId } },
		threadCursor: { ...group.threadCursor, [key]: { ...group.threadCursor?.[key], [botId]: cursor } },
	};
}

/** Who a reply without an @ goes to: the member who spoke last in the thread (or the one the user addressed last and who has yet to answer). */
export function followUpTarget(threadMessages: readonly GroupMessage[], members: readonly string[]): string | undefined {
	const last = [...threadMessages].reverse().find((m) => m.from.kind !== "system");
	if (!last) return undefined;
	if (last.from.kind === "bot") return members.includes(last.from.botId) ? last.from.botId : undefined;
	const only = last.mentions?.length === 1 ? last.mentions[0] : undefined;
	return only && members.includes(only) ? only : undefined;
}

export type ThreadState = "running" | "ask" | "idle";

export interface ThreadSummary {
	root: number;
	title: string;
	replyCount: number;
	lastAt: number;
	/** Bot ids that spoke in the thread, in order of first appearance. */
	participants: string[];
	state: ThreadState;
}

const flat = (s: string) => s.replace(/\s+/g, " ").trim();
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);

/** Every thread that has at least one reply, newest activity first. `running` lists the roots a bot is working in right now. */
export function summarizeThreads(messages: readonly GroupMessage[], running: readonly number[] = []): ThreadSummary[] {
	const byRoot = new Map<number, GroupMessage[]>();
	for (const m of messages) if (m.threadRoot !== undefined) byRoot.set(m.threadRoot, [...(byRoot.get(m.threadRoot) ?? []), m]);
	const out: ThreadSummary[] = [];
	for (const [root, replies] of byRoot) {
		const head = messages.find((m) => m.seq === root);
		if (!head) continue;
		const all = [head, ...replies];
		const participants: string[] = [];
		for (const m of all) if (m.from.kind === "bot" && !participants.includes(m.from.botId)) participants.push(m.from.botId);
		const last = [...all].reverse().find((m) => m.from.kind !== "system") ?? head;
		// "Needs you": the last word is a member's, and it ends on a question.
		const asks = last.from.kind === "bot" && /[?？]\s*$/.test(last.text.trim());
		out.push({
			root,
			title: clip(flat(head.summary ?? head.text), 40),
			replyCount: replies.length,
			lastAt: all[all.length - 1]?.at ?? head.at,
			participants,
			state: running.includes(root) ? "running" : asks ? "ask" : "idle",
		});
	}
	return out.sort((a, b) => b.lastAt - a.lastAt);
}
