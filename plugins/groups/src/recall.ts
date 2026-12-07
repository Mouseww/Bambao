import type { GroupMessage } from "./types.ts";

/** Why a message cannot be recalled, or null when it can. Only what is still in the recent file can go. */
export function recallRefusal(messages: readonly GroupMessage[], seq: number): string | null {
	const m = messages.find((x) => x.seq === seq);
	if (!m) return "找不到这条消息（太早的消息不能撤回）";
	if (m.from.kind === "system") return "系统消息不能撤回";
	if (m.taskId || m.proposalId) return "任务和提议卡片不能撤回";
	if (messages.some((x) => x.threadRoot === seq)) return "这条消息下已有话题回复，不能撤回";
	return null;
}
