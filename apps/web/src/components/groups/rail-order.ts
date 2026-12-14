import type { Bot, GroupSummary } from "./api.ts";

/** Most bots the rail shows before the rest are left to the member library. */
export const RAIL_MAX = 6;

/** Pinned bots first, then the ones talked to most recently, then the rest; capped so the rail stays short. */
export function railOrder(bots: Bot[], chats: GroupSummary[], pins: string[]): Bot[] {
	const last = (id: string) => Math.max(0, ...chats.filter((g) => g.kind === "direct" && g.members[0] === id).map((g) => g.updatedAt));
	const rank = (b: Bot) => (pins.includes(b.id) ? 2 : last(b.id) > 0 ? 1 : 0);
	return [...bots].sort((a, b) => rank(b) - rank(a) || (rank(a) === 2 ? pins.indexOf(a.id) - pins.indexOf(b.id) : last(b.id) - last(a.id))).slice(0, RAIL_MAX);
}
