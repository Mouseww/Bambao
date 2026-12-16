// Pure helpers over a PI AgentSession: token estimates, context breakdown and message text.
import type { AgentSession } from "@earendil-works/pi-coding-agent";
import type { ContextBreakdown } from "@bambao/protocol";

const CJK = /[\u3000-\u9fff\uac00-\ud7af\uff00-\uffef]/gu;

export { firstUserText } from "../../first-text.ts";

/**
 * A size estimate kept in two parts, because they behave differently across tokenizers. CJK text runs close to one token
 * per character everywhere; Latin text, code, JSON and paths are guessed at 4 characters per token, which is right for
 * English prose but undercounts code by 1.5-2x on newer tokenizers. Only that second part is corrected against the total
 * the model reports (see contextBreakdown).
 */
export interface Estimate {
	/** CJK characters and pictures: taken as they are. */
	fixed: number;
	/** Everything else at 4 characters per token: the part a reported total may scale. */
	latin: number;
}

const add = (a: Estimate, b: Estimate): Estimate => ({ fixed: a.fixed + b.fixed, latin: a.latin + b.latin });
const NONE: Estimate = { fixed: 0, latin: 0 };
const sum = (e: Estimate): number => e.fixed + e.latin;

export function splitTokens(text: string): Estimate {
	const cjk = text.match(CJK)?.length ?? 0;
	return { fixed: cjk, latin: Math.ceil((text.length - cjk) / 4) };
}

export function approxTokens(text: string): number {
	return sum(splitTokens(text));
}

interface Usage {
	totalTokens?: number;
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
}

/**
 * Same arithmetic as the PI agent's own calculateContextTokens. Kept here so this module (loaded at server start) never imports
 * the PI package at runtime: it is an optional install and may be absent.
 */
const contextTokens = (u: Usage): number => u.totalTokens || u.input + u.output + u.cacheRead + u.cacheWrite;

interface Block {
	type: string;
	text?: string;
	thinking?: string;
	name?: string;
	arguments?: unknown;
}

function estimateSplit(m: AgentSession["messages"][number]): Estimate {
	const r = m as unknown as { content?: string | Block[]; summary?: string; command?: string; output?: string };
	let n = splitTokens(`${r.summary ?? ""}${r.command ?? ""}${r.output ?? ""}`);
	if (typeof r.content === "string") return add(n, splitTokens(r.content));
	for (const b of r.content ?? []) {
		if (b.type === "text") n = add(n, splitTokens(b.text ?? ""));
		else if (b.type === "thinking") n = add(n, splitTokens(b.thinking ?? ""));
		else if (b.type === "toolCall") n = add(n, splitTokens(`${b.name ?? ""}${JSON.stringify(b.arguments ?? {})}`));
		else if (b.type === "image") n = add(n, { fixed: 1200, latin: 0 });
	}
	return n;
}

export function estimateTokens(m: AgentSession["messages"][number]): number {
	return sum(estimateSplit(m));
}

/** Rough size of a normalized transcript, for runtimes that only report usage after a turn has run. */
export function estimateTranscript(messages: readonly unknown[]): number {
	return messages.reduce<number>((n, m) => n + estimateTokens(m as AgentSession["messages"][number]), 0);
}

/** Whether any reply in the current context carries provider-reported usage (some gateways report none). */
export function hasReportedUsage(s: AgentSession): boolean {
	return s.messages.some((m) => {
		const a = m as unknown as { role: string; stopReason?: string; usage?: Usage };
		return a.role === "assistant" && a.stopReason !== "aborted" && a.stopReason !== "error" && !!a.usage && contextTokens(a.usage) > 0;
	});
}

/**
 * What one reply takes in the context: the model's own output count when it reported one, else the estimate. The count
 * includes reasoning the transcript holds only as a summary or a signature, which no character count can see.
 */
function replyTokens(m: AgentSession["messages"][number]): number {
	const usage = (m as unknown as { usage?: Usage }).usage;
	return usage && usage.output > 0 ? usage.output : estimateTokens(m);
}

/** Bounds of the correction of the Latin part: outside them something else is off, and the rest stays visible as unattributed. */
const MIN_SCALE = 0.5;
const MAX_SCALE = 3;

/**
 * The context by part. Replies are counted by the model's own output (see replyTokens). With `total` (the size the model
 * reported), the Latin part of the others is scaled by one factor so the parts add up to it; the CJK part and pictures
 * stay as estimated. Without that correction most of a long, code-heavy chat showed up as "unattributed".
 */
export function contextBreakdown(s: AgentSession, total?: number): ContextBreakdown {
	const keys = ["system", "tools", "user", "toolResults", "other"] as const;
	const parts: Record<(typeof keys)[number], Estimate> = { system: splitTokens(s.systemPrompt), tools: NONE, user: NONE, toolResults: NONE, other: NONE };
	let assistant = 0;
	const active = new Set(s.getActiveToolNames());
	for (const t of s.getAllTools()) {
		if (active.has(t.name)) parts.tools = add(parts.tools, splitTokens(JSON.stringify({ name: t.name, description: t.description, parameters: t.parameters })));
	}
	for (const m of s.messages) {
		// The system message mirrors `systemPrompt` + tool definitions, already counted above.
		if (m.role === "system") continue;
		if (m.role === "assistant") {
			assistant += replyTokens(m);
			continue;
		}
		const key = m.role === "user" ? "user" : m.role === "toolResult" ? "toolResults" : "other";
		parts[key] = add(parts[key], estimateSplit(m));
	}
	let f = 1;
	if (total !== undefined) {
		const fixed = keys.reduce((a, k) => a + parts[k].fixed, 0);
		const latin = keys.reduce((a, k) => a + parts[k].latin, 0);
		if (latin > 0) f = Math.min(MAX_SCALE, Math.max(MIN_SCALE, (total - assistant - fixed) / latin));
	}
	const out: ContextBreakdown = { system: 0, tools: 0, user: 0, assistant, toolResults: 0, other: 0 };
	for (const k of keys) out[k] = Math.round(parts[k].fixed + parts[k].latin * f);
	return out;
}

/** The reply text of the last assistant message. */
export function lastReply(session: AgentSession): string {
	for (let i = session.messages.length - 1; i >= 0; i--) {
		const m = session.messages[i] as unknown as { role: string; content?: Block[] | string };
		if (m.role !== "assistant") continue;
		if (typeof m.content === "string") return m.content;
		return (m.content ?? []).map((b) => (b.type === "text" ? (b.text ?? "") : "")).join("").trim();
	}
	return "";
}
