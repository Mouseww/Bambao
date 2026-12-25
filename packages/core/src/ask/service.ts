// 问一下: answers a question about a conversation from a snapshot of its messages. The agent behind it has its own thread
// and a few tools: it can look at the subagents and propose a message for the main agent or a subagent, which leaves only
// when the user approves it (`decide`). The conversation itself is only read; nothing here prompts it, queues on it or
// writes its files. Without `deps.link` it is one model call with no tools.
import { randomUUID } from "node:crypto";
import {
	ASK_PROPOSAL_MAX_CHARS,
	ASK_PROPOSAL_MAX_PENDING,
	AppError,
	encodeError,
	type AskAction,
	type AskProposal,
	type AskState,
	type AskTarget,
	type AskThread,
	type AskTurn,
	type ChatMessage,
	type ModelRef,
	type SessionEvent,
	type ThinkingLevel,
} from "@bambao/protocol";
import { renderTranscript } from "../agent/handoff.ts";
import type { AskStore } from "./store.ts";

/** The parts of a pi-ai model call this service uses; kept narrow so tests can fake it. */
export interface AskStreamEvent {
	type: string;
	delta?: string;
}
export interface AskReply {
	stopReason: string;
	errorMessage?: string;
	content: { type: string; text?: string; id?: string; name?: string; arguments?: Record<string, unknown> }[];
}
export interface AskStream extends AsyncIterable<AskStreamEvent> {
	result(): Promise<AskReply>;
}
/** A tool the model may call; `parameters` is a JSON schema. */
export interface AskTool {
	name: string;
	description: string;
	parameters: Record<string, unknown>;
}
export type AskMessage =
	| { role: "user"; content: string; timestamp: number }
	/** The model's own reply, handed back as it came (it carries provider fields the next call needs). */
	| ({ role: "assistant"; content: AskReply["content"] } & Record<string, unknown>)
	| { role: "toolResult"; toolCallId: string; toolName: string; content: { type: "text"; text: string }[]; isError: boolean; timestamp: number };
export interface AskContext {
	systemPrompt: string;
	messages: AskMessage[];
	/** Only given to an agent with a link; absent means a plain answer. */
	tools?: AskTool[];
}
export interface AskModel {
	ref: ModelRef;
	contextWindow?: number;
	/** Starts the call; must not pass any tools. */
	thinkingLevels?: ThinkingLevel[];
	stream(context: AskContext, signal: AbortSignal, reasoning?: Exclude<ThinkingLevel, "off">): AskStream;
}

/** What the side agent can reach beyond the conversation; its absence turns the tools off. */
export interface AskLink {
	/** Progress of the conversation's subagents, or of one. */
	progress(sessionId: string, id?: string): string;
	/** A subagent of the conversation, or undefined when there is none by that id. */
	subagent(sessionId: string, id: string): { id: string; agent: string } | undefined;
	/** Hands an approved message to its target; throws with the reason when it cannot be delivered. */
	deliver(sessionId: string, to: AskTarget, text: string): Promise<void>;
	/**
	 * A question for the main agent, answered in parallel by a copy of it: the real run goes on undisturbed, whether it is
	 * busy or idle. Throws with the reason when it cannot be answered.
	 */
	askMain(sessionId: string, question: string, signal: AbortSignal): Promise<string>;
	/** The same for a subagent, whether it is running or finished. */
	askSubagent(sessionId: string, id: string, question: string, signal: AbortSignal): Promise<string>;
}

export interface AskDeps {
	store: AskStore;
	link?: AskLink;
	/** The conversation's messages right now (including a reply still being written); throws when it is not open. */
	messages(sessionId: string): readonly ChatMessage[];
	/** The model to answer with: `preferred` when it can be called, else the conversation's own, else a gateway's. */
	model(sessionId: string, preferred?: ModelRef): AskModel | undefined;
	defaultThinking?(): ThinkingLevel | undefined;
	emit(sessionId: string, event: SessionEvent): void;
}

const ANSWER_TIMEOUT_MS = 120_000;
/** Most model calls one question may take (each tool round is one more). */
const MAX_ROUNDS = 6;
const TOOL_OUTPUT_CHARS = 12_000;
const DEFAULT_WINDOW = 128_000;
/** Share of the model's context window the conversation may take, in characters (about 4 per token, so 50%). */
const WINDOW_CHARS_PER_TOKEN = 2;
const MAX_TRANSCRIPT_CHARS = 600_000;
const TOOL_RESULT_CHARS = 2_000;
/** Earlier questions and answers of the side thread carried into a new question. */
const THREAD_TURNS = 10;
const THREAD_ANSWER_CHARS = 4_000;

export const ASK_SYSTEM_PROMPT = [
	"You answer questions about a conversation between a user and an AI agent. The conversation is given inside <conversation>.",
	"You are a bystander: you have no tools, cannot read or change files, and cannot run commands. Do not offer to.",
	"Answer only from the conversation and general knowledge. When the conversation does not contain what is asked, say so plainly.",
	"Be brief and concrete. Reply in the language of the question.",
].join("\n");

export const ASK_AGENT_SYSTEM_PROMPT = [
	"You are the side assistant of a conversation between a user and an AI agent (the main agent). The conversation is given inside <conversation>.",
	"You have no access to files or commands. Answer from the conversation and general knowledge; when it does not contain what is asked, say so plainly.",
	"Tools: subagent_status shows how the main agent's subagents are doing. ask_main and ask_subagent put a question to those agents: a parallel copy of the agent answers from its record while the real one keeps working, so asking never interrupts it (the answer may lag what it is doing this second). send_to_main and send_to_subagent propose a message for the main agent or a running subagent.",
	"Use ask_* to find out something that only that agent knows (why it chose something, what it found, what it is doing). Use send_* only to hand it something to act on.",
	"A proposal is only a draft shown to the user, who decides whether it is sent. Never say it was sent: say it is waiting for their approval. Propose only when the user asks you to pass something on, or when it plainly serves what they asked; write it as a message to that agent, with everything it needs, in the language of the conversation.",
	"Be brief and concrete. Reply in the language of the question.",
].join("\n");

const RELAY_SYSTEM_PROMPT = [
	"You write one message from a user to the main AI agent of their conversation. The conversation and your earlier answers are given for context.",
	"Output only the message, addressed to the main agent, in the language of the conversation. Keep just what it needs to know or do, self-contained, without greetings and without mentioning this side thread.",
	"Do not repeat the whole answer or explanations meant for the user.",
].join("\n");
const RELAY_INSTRUCTION = "Write the message the user wants to send to the main agent, based on your answer to the question below.";

const TOOLS: AskTool[] = [
	{
		name: "subagent_status",
		description: "Progress of the subagents the main agent started in this conversation: state, time, the tool in use and the last steps. Pass id for one run.",
		parameters: { type: "object", properties: { id: { type: "string", description: "Run id from an earlier call; leave out to list every run" } } },
	},
	{
		name: "ask_main",
		description: "Ask the main agent a question. A parallel copy of it answers from the conversation record; the real agent is not interrupted and does not see the question.",
		parameters: { type: "object", required: ["question"], properties: { question: { type: "string" } } },
	},
	{
		name: "ask_subagent",
		description: "Ask a subagent a question about its work. A parallel copy answers from its record; the real run is not interrupted and does not see the question.",
		parameters: { type: "object", required: ["id", "question"], properties: { id: { type: "string", description: "Run id" }, question: { type: "string" } } },
	},
	{
		name: "send_to_main",
		description: "Propose a message for the main agent. It is shown to the user, who edits and approves it before it is sent.",
		parameters: { type: "object", required: ["text"], properties: { text: { type: "string", description: "The message, addressed to the main agent" } } },
	},
	{
		name: "send_to_subagent",
		description: "Propose a message for a running subagent. It is shown to the user, who edits and approves it before it is sent.",
		parameters: { type: "object", required: ["id", "text"], properties: { id: { type: "string", description: "Run id" }, text: { type: "string", description: "The message, addressed to that subagent" } } },
	},
];

function counted(m: ChatMessage): boolean {
	return m.role === "user" || m.role === "assistant";
}

function textOf(reply: AskReply): string {
	return reply.content.map((c) => (c.type === "text" ? (c.text ?? "") : "")).join("");
}

function clip(text: string, max: number): string {
	return text.length > max ? `${text.slice(0, max)}…` : text;
}

/** The single user message of a question: the conversation, the side thread so far, then the question. */
export function askPrompt(messages: readonly ChatMessage[], earlier: readonly AskTurn[], question: string, contextWindow?: number, proposals: readonly AskProposal[] = []): string {
	const totalChars = Math.min((contextWindow || DEFAULT_WINDOW) * WINDOW_CHARS_PER_TOKEN, MAX_TRANSCRIPT_CHARS);
	const lines = renderTranscript(messages, { totalChars, toolResultChars: TOOL_RESULT_CHARS });
	const parts = [`<conversation>\n${lines.length ? lines.join("\n") : "(the conversation has no messages yet)"}\n</conversation>`];
	const done = earlier.filter((t) => !t.pending && !t.error && t.answer).slice(-THREAD_TURNS);
	if (done.length) {
		const outcome = { pending: "the user has not decided yet", sent: "the user sent it", rejected: "the user rejected it", failed: "it could not be delivered" } as const;
		const thread = done
			.map((t) => {
				const drafts = proposals.filter((p) => p.turnId === t.id).map((p) => `\n[You proposed to ${p.to.kind === "main" ? "the main agent" : `subagent ${p.to.id}`}: "${clip(p.text, 300)}" - ${outcome[p.status]}]`);
				return `Q: ${t.question}\nA: ${clip(t.answer, THREAD_ANSWER_CHARS)}${drafts.join("")}`;
			})
			.join("\n\n");
		parts.push(`<earlier_questions>\n${thread}\n</earlier_questions>`);
	}
	parts.push(question);
	return parts.join("\n\n");
}

/** One tool-less call to `model`, for callers that only need the text (a question about a subagent's record). */
export async function completeText(model: AskModel, system: string, prompt: string, signal: AbortSignal): Promise<string> {
	const stream = model.stream({ systemPrompt: system, messages: [{ role: "user", content: prompt, timestamp: Date.now() }] }, signal);
	for await (const _ of stream) void _;
	const reply = await stream.result();
	if (reply.stopReason === "error") throw new Error(reply.errorMessage || "model request failed");
	if (reply.stopReason === "aborted") throw new Error(signal.aborted ? "已取消或超时" : "stopped");
	return textOf(reply);
}

export class AskService {
	private readonly running = new Map<string, { turnId: string; controller: AbortController }>();

	private readonly deps: AskDeps;

	constructor(deps: AskDeps) {
		this.deps = deps;
	}

	private resolveModel(sessionId: string, thread: AskThread) {
		const model = this.deps.model(sessionId, thread.model);
		if (!model) return undefined;
		const levels = model.thinkingLevels ?? [];
		const wanted = thread.thinking && levels.includes(thread.thinking) ? thread.thinking : this.deps.defaultThinking?.() ?? "medium";
		const level = levels.includes(wanted) ? wanted : levels.includes("medium") ? "medium" : levels.find((l) => l !== "off") ?? levels[0];
		return {
			...model,
			level,
			stream: (context: AskContext, signal: AbortSignal) => level && level !== "off" ? model.stream(context, signal, level) : model.stream(context, signal),
		};
	}

	state(sessionId: string): AskState {
		const thread = this.deps.store.get(sessionId);
		const model = this.resolveModel(sessionId, thread);
		return {
			...thread,
			...(model ? { effectiveModel: model.ref, thinkingLevels: model.thinkingLevels, effectiveThinking: model.level } : {}),
			...(this.deps.store.unsaved(sessionId) ? { unsaved: true } : {}),
		};
	}

	/** Tells the clients the thread changed. */
	announce(sessionId: string): void {
		this.deps.emit(sessionId, { type: "ask_update", ask: this.state(sessionId) });
	}

	/** The model this conversation's side thread uses, with its thinking level applied. */
	modelFor(sessionId: string): AskModel | undefined {
		return this.resolveModel(sessionId, this.deps.store.get(sessionId));
	}

	/** Starts answering; resolves once the question is in the thread, not when the answer is done. */
	send(sessionId: string, question: string): { turnId: string } {
		const q = question.trim();
		if (!q) throw new AppError("messageEmpty");
		if (this.running.has(sessionId)) throw new AppError("askBusy");
		const messages = this.deps.messages(sessionId);
		const thread = this.deps.store.get(sessionId);
		const model = this.resolveModel(sessionId, thread);
		if (!model) throw new AppError("askNoModel");

		const turn: AskTurn = {
			id: randomUUID(),
			question: q,
			answer: "",
			basedOn: messages.length,
			basedOnTurns: messages.filter(counted).length,
			model: `${model.ref.provider}/${model.ref.id}`,
			at: Date.now(),
			pending: true,
		};
		const prompt = askPrompt(messages, thread.turns, q, model.contextWindow, thread.proposals);
		this.deps.store.hold(sessionId, { ...thread, turns: [...thread.turns, turn] });
		const controller = new AbortController();
		this.running.set(sessionId, { turnId: turn.id, controller });
		this.announce(sessionId);
		void this.answer(sessionId, turn.id, model, prompt, controller);
		return { turnId: turn.id };
	}

	private async answer(sessionId: string, turnId: string, model: AskModel, prompt: string, controller: AbortController): Promise<void> {
		let text = "";
		let error: string | undefined;
		const agent = this.deps.link !== undefined;
		const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(ANSWER_TIMEOUT_MS)]);
		const messages: AskMessage[] = [{ role: "user", content: prompt, timestamp: Date.now() }];
		try {
			for (let round = 1; ; round++) {
				const stream = model.stream({ systemPrompt: agent ? ASK_AGENT_SYSTEM_PROMPT : ASK_SYSTEM_PROMPT, messages, ...(agent ? { tools: TOOLS } : {}) }, signal);
				// Text of a later round follows the earlier one after a blank line, in the stream and in the saved answer alike.
				const gap = text ? "\n\n" : "";
				let streamed = "";
				for await (const ev of stream) {
					if (ev.type !== "text_delta" || !ev.delta) continue;
					this.deps.emit(sessionId, { type: "ask_delta", turnId, delta: (streamed ? "" : gap) + ev.delta });
					streamed += ev.delta;
				}
				const reply = await stream.result();
				if (reply.stopReason === "aborted") {
					error = controller.signal.aborted ? "stopped" : "timeout";
					if (streamed) text += gap + streamed;
					break;
				}
				if (reply.stopReason === "error") {
					error = reply.errorMessage || "error";
					if (streamed) text += gap + streamed;
					break;
				}
				const piece = textOf(reply) || streamed;
				if (piece) text += gap + piece;
				const calls = reply.content.filter((c) => c.type === "toolCall" && c.name);
				if (!agent || !calls.length || round >= MAX_ROUNDS) break;
				messages.push({ ...reply, role: "assistant" } as AskMessage);
				for (const call of calls) {
					let result: { text: string; isError: boolean };
					try {
						result = await this.useTool(sessionId, turnId, call.name as string, call.arguments ?? {}, signal);
					} catch (err) {
						result = { text: err instanceof Error ? err.message : String(err), isError: true };
					}
					messages.push({ role: "toolResult", toolCallId: call.id ?? "", toolName: call.name as string, content: [{ type: "text", text: clip(result.text, TOOL_OUTPUT_CHARS) }], isError: result.isError, timestamp: Date.now() });
				}
			}
		} catch (err) {
			error = controller.signal.aborted ? "stopped" : signal.aborted ? "timeout" : err instanceof Error ? err.message : String(err);
		} finally {
			this.running.delete(sessionId);
		}
		this.finish(sessionId, turnId, text, error);
	}

	/** Runs one tool call of the agent; a failure is the tool's result, so the model can react to it. */
	private async useTool(sessionId: string, turnId: string, name: string, args: Record<string, unknown>, signal: AbortSignal): Promise<{ text: string; isError: boolean }> {
		const link = this.deps.link;
		const fail = (text: string) => ({ text, isError: true });
		if (!link) return fail("No tools are available.");
		const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
		if (name === "subagent_status") {
			const id = str(args.id);
			this.note(sessionId, turnId, { tool: name, ...(id ? { detail: id } : {}) });
			return { text: link.progress(sessionId, id || undefined), isError: false };
		}
		if (name === "ask_main" || name === "ask_subagent") {
			const question = str(args.question);
			if (!question) return fail("`question` is empty.");
			const id = str(args.id);
			if (name === "ask_subagent" && !link.subagent(sessionId, id)) return fail(`There is no subagent ${id || "(no id given)"}. Call subagent_status to see the runs.`);
			this.note(sessionId, turnId, { tool: name, ...(name === "ask_subagent" ? { detail: id } : {}) });
			try {
				const reply = name === "ask_main" ? await link.askMain(sessionId, question, signal) : await link.askSubagent(sessionId, id, question, signal);
				return { text: `${name === "ask_main" ? "The main agent" : `Subagent ${id}`} answers (a parallel copy replied from its record; the real one was not interrupted):\n${reply}`, isError: false };
			} catch (err) {
				return fail(err instanceof Error ? err.message : String(err));
			}
		}
		if (name !== "send_to_main" && name !== "send_to_subagent") return fail(`Unknown tool ${name}.`);
		// The question may have been cleared while the model was still working on it.
		if (!this.deps.store.get(sessionId).turns.some((t) => t.id === turnId)) return fail("This conversation with the user was cleared; stop here.");
		const text = str(args.text);
		if (!text) return fail("`text` is empty.");
		if (text.length > ASK_PROPOSAL_MAX_CHARS) return fail(`The message is too long (at most ${ASK_PROPOSAL_MAX_CHARS} characters). Shorten it.`);
		let to: AskTarget = { kind: "main" };
		if (name === "send_to_subagent") {
			const sub = link.subagent(sessionId, str(args.id));
			if (!sub) return fail(`There is no subagent ${str(args.id) || "(no id given)"}. Call subagent_status to see the runs.`);
			to = { kind: "subagent", id: sub.id, agent: sub.agent };
		}
		const thread = this.deps.store.get(sessionId);
		const open = (thread.proposals ?? []).filter((p) => p.status === "pending");
		if (open.some((p) => p.text === text && p.to.kind === to.kind && (p.to.kind === "main" || (to.kind === "subagent" && p.to.id === to.id)))) {
			return { text: "The same message is already waiting for the user's approval.", isError: false };
		}
		if (open.length >= ASK_PROPOSAL_MAX_PENDING) return fail("Too many proposed messages are waiting for the user. Ask them to deal with those first.");
		const proposal: AskProposal = { id: randomUUID(), turnId, to, text, status: "pending", at: Date.now() };
		this.patch(sessionId, (t) => ({ ...t, proposals: [...(t.proposals ?? []), proposal] }));
		this.note(sessionId, turnId, { tool: name, detail: to.kind === "main" ? "main" : to.id });
		return { text: "Proposed. The user sees it now and decides whether to send it; it is not sent yet. Tell them it is waiting for their approval.", isError: false };
	}

	/** Records what the agent did on its turn and shows it at once. */
	private note(sessionId: string, turnId: string, action: AskAction): void {
		this.patch(sessionId, (t) => ({ ...t, turns: t.turns.map((x) => (x.id === turnId ? { ...x, actions: [...(x.actions ?? []), action] } : x)) }));
	}

	/** Changes the thread in memory (the turn is still being written) and tells the clients. */
	private patch(sessionId: string, change: (t: AskThread) => AskThread): void {
		this.deps.store.hold(sessionId, change(this.deps.store.get(sessionId)));
		this.announce(sessionId);
	}

	private finish(sessionId: string, turnId: string, answer: string, error: string | undefined): void {
		const thread = this.deps.store.get(sessionId);
		// The thread may have been cleared or the conversation deleted while the answer was written.
		if (!thread.turns.some((t) => t.id === turnId)) return;
		const turns = thread.turns.map((t) => (t.id === turnId ? { ...t, answer, pending: false, ...(error ? { error } : {}) } : t));
		this.deps.store.save(sessionId, { ...thread, turns });
		this.announce(sessionId);
	}

	/**
	 * Writes the message for the main agent that follows from one answer: only what it needs to know or do, not the answer
	 * itself. Always ends in a pending proposal (or an error), so it does not depend on the model choosing to call a tool.
	 */
	async relay(sessionId: string, turnId: string): Promise<AskState> {
		if (this.running.has(sessionId) || this.drafting.has(sessionId)) throw new AppError("askBusy");
		const thread = this.deps.store.get(sessionId);
		const turn = thread.turns.find((t) => t.id === turnId);
		if (!turn || turn.pending || !turn.answer) throw new AppError("askProposalGone");
		const model = this.resolveModel(sessionId, thread);
		if (!model) throw new AppError("askNoModel");
		const open = (thread.proposals ?? []).filter((p) => p.status === "pending");
		if (open.length >= ASK_PROPOSAL_MAX_PENDING) throw new AppError("askProposalGone");
		const prompt = askPrompt(this.deps.messages(sessionId), thread.turns, `${RELAY_INSTRUCTION}\n\nThe answer to relay came from this question: ${turn.question}`, model.contextWindow, thread.proposals);
		this.drafting.add(sessionId);
		let text: string;
		try {
			text = (await completeText(model, RELAY_SYSTEM_PROMPT, prompt, AbortSignal.timeout(ANSWER_TIMEOUT_MS))).trim();
		} finally {
			this.drafting.delete(sessionId);
		}
		if (!text) throw new AppError("messageEmpty");
		const proposal: AskProposal = { id: randomUUID(), turnId, to: { kind: "main" }, text: text.slice(0, ASK_PROPOSAL_MAX_CHARS), status: "pending", at: Date.now() };
		this.deps.store.save(sessionId, { ...this.deps.store.get(sessionId), proposals: [...(this.deps.store.get(sessionId).proposals ?? []), proposal] });
		this.announce(sessionId);
		return this.state(sessionId);
	}

	private readonly drafting = new Set<string>();

	/** Proposals being delivered right now, so a double click cannot send one twice. */
	private readonly delivering = new Set<string>();

	/** The user's decision on a proposed message: reject it, or approve it (with their edit) and hand it over. */
	async decide(sessionId: string, proposalId: string, action: "approve" | "reject", text?: string): Promise<AskState> {
		const found = this.deps.store.get(sessionId).proposals?.find((p) => p.id === proposalId);
		if (!found || (found.status !== "pending" && found.status !== "failed") || this.delivering.has(proposalId)) throw new AppError("askProposalGone");
		const update = (change: Partial<AskProposal>) => {
			const next: AskProposal = { ...found, ...change };
			if (change.status !== "failed") delete next.error;
			const thread = this.deps.store.get(sessionId);
			this.deps.store.hold(sessionId, { ...thread, proposals: (thread.proposals ?? []).map((p) => (p.id === proposalId ? next : p)) });
		};
		const settle = (): AskState => {
			this.deps.store.save(sessionId, this.deps.store.get(sessionId));
			this.announce(sessionId);
			return this.state(sessionId);
		};
		if (action === "reject") {
			update({ status: "rejected" });
			return settle();
		}
		const body = (text ?? found.text).trim();
		if (!body || body.length > ASK_PROPOSAL_MAX_CHARS) throw new AppError("messageEmpty");
		if (!this.deps.link) throw new AppError("notSupported");
		this.delivering.add(proposalId);
		try {
			await this.deps.link.deliver(sessionId, found.to, body);
			update({ status: "sent", text: body });
		} catch (err) {
			update({ status: "failed", text: body, error: encodeError(err) });
		} finally {
			this.delivering.delete(proposalId);
		}
		return settle();
	}

	abort(sessionId: string): void {
		this.running.get(sessionId)?.controller.abort();
	}

	setThinking(sessionId: string, level: ThinkingLevel | null): AskState {
		const { thinking: _old, ...thread } = this.deps.store.get(sessionId);
		this.deps.store.save(sessionId, level ? { ...thread, thinking: level } : thread);
		this.announce(sessionId);
		return this.state(sessionId);
	}

	setModel(sessionId: string, model: ModelRef | null): AskState {
		const { model: _old, ...rest } = this.deps.store.get(sessionId);
		const thread: AskThread = model ? { ...rest, model } : rest;
		this.deps.store.save(sessionId, thread);
		this.announce(sessionId);
		return this.state(sessionId);
	}

	clear(sessionId: string): { undoToken: string } {
		this.abort(sessionId);
		const undoToken = this.deps.store.clear(sessionId);
		this.announce(sessionId);
		return { undoToken };
	}

	restore(sessionId: string, undoToken: string): AskState {
		if (!this.deps.store.restore(sessionId, undoToken)) throw new AppError("askUndoExpired");
		this.announce(sessionId);
		return this.state(sessionId);
	}

	/** The conversation was deleted: stop any answer and delete the thread. */
	erase(sessionId: string): void {
		this.abort(sessionId);
		this.deps.store.erase(sessionId);
	}
}
