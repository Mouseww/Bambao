import type { RunningState } from "./api.ts";

export type MemberState = "working" | "queued" | "idle";

/** What each member is doing in this group right now. */
export function memberState(botId: string, running: RunningState | null | undefined): MemberState {
	if (running?.active.some((a) => a.botId === botId)) return "working";
	if (running?.queue.includes(botId)) return "queued";
	return "idle";
}
