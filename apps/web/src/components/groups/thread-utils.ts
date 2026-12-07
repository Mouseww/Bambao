import { type Bot, botById, type GroupMessage } from "./api.ts";
import type { ThreadInfo } from "./MessageRow.tsx";

/** Messages of one thread: the root and everything written under it. */
export const threadMessages = (messages: readonly GroupMessage[], root: number): GroupMessage[] => messages.filter((m) => m.seq === root || m.threadRoot === root);

/** The main stream: replies live in their thread, not here. */
export const mainStream = (messages: readonly GroupMessage[]): GroupMessage[] => messages.filter((m) => m.threadRoot === undefined);

/** For every root with replies: how many, and which members spoke in the thread. */
export function threadInfos(messages: readonly GroupMessage[], bots: readonly Bot[]): Map<number, ThreadInfo> {
	const out = new Map<number, ThreadInfo>();
	for (const m of messages) {
		if (m.threadRoot === undefined) continue;
		const cur = out.get(m.threadRoot) ?? { count: 0, participants: [] };
		const bot = m.from.kind === "bot" ? botById(bots, m.from.botId) : undefined;
		out.set(m.threadRoot, { count: cur.count + 1, participants: bot && !cur.participants.includes(bot) ? [...cur.participants, bot] : cur.participants });
	}
	return out;
}

/** The member who spoke last in a thread: a reply without an @ goes to them. */
export function lastSpeaker(thread: readonly GroupMessage[], bots: readonly Bot[]): Bot | undefined {
	const last = [...thread].reverse().find((m) => m.from.kind !== "system");
	return last?.from.kind === "bot" ? botById(bots, last.from.botId) : undefined;
}
