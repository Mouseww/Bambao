// What B accepts from a peer's `pi.stream` options and what it lets cross back (docs/own-device-models-phase2.md §1).
// pi-ai merges some options (samplingParams, metadata, thinkingBudgets) into the upstream request body as they are,
// so B rebuilds every option from known keys and checked values; nothing from the peer is spread or copied whole.
// Upstream error text can carry endpoints and keys, so it is redacted before it crosses and before it is logged.
import type { Api, AssistantMessage, Model } from "@earendil-works/pi-ai";
import type { WireStreamOptions } from "./pi-wire.ts";

/** Upper bounds for the numeric options a peer may set. */
export const MAX_TIMEOUT_MS = 10 * 60_000;
export const MAX_RETRIES = 5;
export const MAX_TEMPERATURE = 2;
export const MAX_SESSION_ID_CHARS = 200;

const SAMPLING_KEYS = ["temperature", "top_p", "top_k", "min_p", "repetition_penalty", "presence_penalty", "frequency_penalty", "seed"] as const;
const BUDGET_KEYS = ["minimal", "low", "medium", "high"] as const;
const REASONING = ["minimal", "low", "medium", "high", "xhigh", "max"] as const;
const TRANSPORTS = ["sse", "websocket", "websocket-cached", "auto"] as const;
const TOOL_CHOICES = ["auto", "none"] as const;
const CACHE_RETENTION = ["none", "short", "long"] as const;

type Raw = Record<string, unknown>;

const own = (o: Raw, key: string): unknown => (Object.prototype.hasOwnProperty.call(o, key) ? o[key] : undefined);
const isRecord = (v: unknown): v is Raw => !!v && typeof v === "object" && !Array.isArray(v);
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const positiveInt = (v: unknown): v is number => Number.isInteger(v) && (v as number) > 0;
const literal = <T extends string>(allowed: readonly T[], v: unknown): T | undefined => (allowed as readonly unknown[]).includes(v) ? (v as T) : undefined;

function samplingParams(raw: unknown): Record<string, number> | undefined {
	if (!isRecord(raw)) return undefined;
	const out: Record<string, number> = {};
	for (const key of SAMPLING_KEYS) {
		const v = own(raw, key);
		if (finite(v)) out[key] = v;
	}
	return Object.keys(out).length ? out : undefined;
}

function thinkingBudgets(raw: unknown): WireStreamOptions["thinkingBudgets"] {
	if (!isRecord(raw)) return undefined;
	const out: Record<string, number> = {};
	for (const key of BUDGET_KEYS) {
		const v = own(raw, key);
		if (positiveInt(v)) out[key] = v;
	}
	return Object.keys(out).length ? out : undefined;
}

/** B's copy of a peer's stream options: known keys only, numbers in range, literals from their allowed sets. */
export function sanitizeStreamOptions(raw: unknown, model: Pick<Model<Api>, "maxTokens">): WireStreamOptions {
	const out: WireStreamOptions = {};
	if (!isRecord(raw)) return out;
	const reasoning = literal(REASONING, own(raw, "reasoning"));
	if (reasoning) out.reasoning = reasoning;
	const maxTokens = own(raw, "maxTokens");
	if (positiveInt(maxTokens)) out.maxTokens = model.maxTokens > 0 ? Math.min(maxTokens, model.maxTokens) : maxTokens;
	const temperature = own(raw, "temperature");
	if (finite(temperature)) out.temperature = Math.min(Math.max(temperature, 0), MAX_TEMPERATURE);
	const sampling = samplingParams(own(raw, "samplingParams"));
	if (sampling) out.samplingParams = sampling;
	const budgets = thinkingBudgets(own(raw, "thinkingBudgets"));
	if (budgets) out.thinkingBudgets = budgets;
	const sessionId = own(raw, "sessionId");
	if (typeof sessionId === "string" && sessionId && sessionId.length <= MAX_SESSION_ID_CHARS) out.sessionId = sessionId;
	const cacheRetention = literal(CACHE_RETENTION, own(raw, "cacheRetention"));
	if (cacheRetention) out.cacheRetention = cacheRetention;
	const toolChoice = literal(TOOL_CHOICES, own(raw, "toolChoice"));
	if (toolChoice) out.toolChoice = toolChoice;
	const transport = literal(TRANSPORTS, own(raw, "transport"));
	if (transport) out.transport = transport;
	const timeoutMs = own(raw, "timeoutMs");
	if (finite(timeoutMs) && timeoutMs > 0) out.timeoutMs = Math.min(timeoutMs, MAX_TIMEOUT_MS);
	const maxRetries = own(raw, "maxRetries");
	if (Number.isInteger(maxRetries) && (maxRetries as number) >= 0) out.maxRetries = Math.min(maxRetries as number, MAX_RETRIES);
	return out;
}

const REDACTIONS: [RegExp, string][] = [
	[/\b(?:https?|wss?):\/\/[^\s"'<>]+/gi, "[url]"],
	[/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [redacted]"],
	[/\b((?:api[-_]?key|access[-_]?token|refresh[-_]?token|token|secret|password|key)\s*["']?\s*[:=]\s*["']?)[^\s"',;&]+/gi, "$1[redacted]"],
	[/\b(?:sk|pk|rk|ak)-[A-Za-z0-9_-]{8,}/g, "[redacted]"],
	[/\bAIza[0-9A-Za-z_-]{20,}/g, "[redacted]"],
	// Long base64 or hex runs: keys, tokens, signatures.
	[/[A-Za-z0-9+/_-]{32,}={0,2}/g, "[redacted]"],
];

/** Upstream text with endpoints, bearer tokens and key-like strings taken out. */
export function redactText(text: string): string {
	let out = text;
	for (const [re, to] of REDACTIONS) out = out.replace(re, to);
	return out;
}

/** A reply as it may cross to the peer: the fields A needs, error text redacted, diagnostics and the rest left out. */
export function cleanMessage(m: AssistantMessage): AssistantMessage {
	const out: AssistantMessage = { role: "assistant", content: m.content, api: m.api, provider: m.provider, model: m.model, usage: m.usage, stopReason: m.stopReason, timestamp: m.timestamp };
	if (m.responseModel !== undefined) out.responseModel = m.responseModel;
	if (m.responseId !== undefined) out.responseId = m.responseId;
	if (m.providerThinkingLevel !== undefined) out.providerThinkingLevel = m.providerThinkingLevel;
	if (m.thinkingLevel !== undefined) out.thinkingLevel = m.thinkingLevel;
	if (m.endTurn !== undefined) out.endTurn = m.endTurn;
	if (m.durationMs !== undefined) out.durationMs = m.durationMs;
	if (typeof m.errorMessage === "string") out.errorMessage = redactText(m.errorMessage);
	return out;
}
