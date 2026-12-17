// Answering another agent's question while the main agent is busy. The reply comes from a second, tool-less model call
// over a snapshot of the conversation, so the main agent's run is never touched: nothing is prompted, steered, queued
// or aborted, and the run does not wait for it. The reply speaks as the main agent ("I"), but it is a copy that cannot
// act and that commits the real one to nothing.
import type { ChatMessage } from "@bambao/protocol";
import { renderTranscript } from "../agent/handoff.ts";
import { type AskModel, completeText } from "./service.ts";

const DEFAULT_WINDOW = 128_000;
/** Share of the model's context window the transcript may take, in characters (about 4 per token, so 50%). */
const WINDOW_CHARS_PER_TOKEN = 2;
const MAX_TRANSCRIPT_CHARS = 600_000;
const TOOL_RESULT_CHARS = 2_000;
const REPLY_TIMEOUT_MS = 60_000;
export const MAX_QUESTION_CHARS = 4_000;

export const PARALLEL_REPLY_SYSTEM = [
	"You are the main agent of the conversation given inside <conversation>, answering a colleague's question while the real you carries on working.",
	"Speak as yourself (\"I\"), from what the record shows: what you did, found, decided and are doing now. Say plainly when the record does not say.",
	"You are a parallel copy: you have no tools and cannot do or change anything. Do not promise to do something, and do not claim to have been interrupted. Anything the colleague wants done must be sent to the real agent as a message.",
	"The <status> tag says whether the real agent is working right now. What it has done since the record ended is not visible to you; say so if the question depends on it.",
	"Be brief and concrete. Reply in the language of the question.",
].join("\n");

export interface ParallelReplyInput {
	model: AskModel;
	messages: readonly ChatMessage[];
	/** Whether the real agent is in the middle of a run. Only informs the reply. */
	busy: boolean;
	/** Who asks, for the reply's framing ("the side assistant", "subagent scout"). */
	from: string;
	question: string;
	signal?: AbortSignal;
}

/** The prompt of one parallel reply: the conversation as it stands, who asks, then the question. */
export function parallelReplyPrompt(input: Pick<ParallelReplyInput, "messages" | "busy" | "from" | "question"> & { contextWindow?: number }): string {
	const totalChars = Math.min((input.contextWindow || DEFAULT_WINDOW) * WINDOW_CHARS_PER_TOKEN, MAX_TRANSCRIPT_CHARS);
	const lines = renderTranscript(input.messages, { totalChars, toolResultChars: TOOL_RESULT_CHARS });
	return [
		`<conversation>\n${lines.length ? lines.join("\n") : "(the conversation has no messages yet)"}\n</conversation>`,
		`<status>${input.busy ? "working: the real agent is in the middle of a run and keeps going while you answer" : "idle: the real agent is waiting for input"}</status>`,
		`Question from ${input.from}:\n${input.question.trim().slice(0, MAX_QUESTION_CHARS)}`,
	].join("\n\n");
}

/** One parallel reply, as the main agent. Throws when the call fails or times out. */
export async function replyAsMain(input: ParallelReplyInput): Promise<string> {
	const signal = AbortSignal.any([AbortSignal.timeout(REPLY_TIMEOUT_MS), ...(input.signal ? [input.signal] : [])]);
	const prompt = parallelReplyPrompt({ ...input, ...(input.model.contextWindow ? { contextWindow: input.model.contextWindow } : {}) });
	const text = (await completeText(input.model, PARALLEL_REPLY_SYSTEM, prompt, signal)).trim();
	return text || "(no answer)";
}
