// What two devices exchange so one can use the other's PI models (docs/own-device-models-phase2.md §1): the
// `pi.models` and `pi.stream` peer methods, their parameters, events and results. Type-only towards PI, so it loads
// where the PI packages are not installed.
import type { AssistantMessage, AssistantMessageEvent, Message, SimpleStreamOptions } from "@earendil-works/pi-ai";

export const PI_MODELS_METHOD = "pi.models";
export const PI_STREAM_METHOD = "pi.stream";
/** An Anthropic Messages request B sends to its own gateway (devices/messages.ts). */
export const MESSAGES_METHOD = "gateway.messages";
/** The api and provider-id prefix of the providers that stand for another device. */
export const DEVICE_API = "bambao-device";
export const DEVICE_PROVIDER_PREFIX = "device:";

/** B sends one of these every so often while a stream runs, so A can tell a quiet model from a dead link. */
export const KEEPALIVE_INTERVAL_MS = 10_000;
/** A gives up on a stream that sent nothing at all (keepalives included) for this long. */
export const STREAM_IDLE_MS = 30_000;
/** B gives up on a model request whose upstream produced no event (keepalives are B's own) for this long. */
export const UPSTREAM_IDLE_MS = 5 * 60_000;
/** Streams one device may run on another at once. */
export const MAX_STREAMS_PER_PEER = 8;

export type DeviceCredential = "apiKey" | "subscription";

export interface DeviceModelCost {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
}

/** One of B's PI models as A sees it. */
export interface DeviceModel {
	provider: string;
	id: string;
	name: string;
	reasoning: boolean;
	input: ("text" | "image")[];
	contextWindow: number;
	maxTokens: number;
	cost: DeviceModelCost;
	thinkingLevels: string[];
	credential: DeviceCredential;
	/** B can also serve it as Anthropic Messages (`gateway.messages`), which Claude Code needs. */
	anthropic?: boolean;
}

export interface PiModelsResult {
	piVersion: string;
	models: DeviceModel[];
}

/**
 * The request options that cross to B; everything else (signal, fetch, keys, headers, callbacks, metadata) stays on A.
 * B checks each value again (pi-sanitize.ts) before it reaches the model request.
 */
export const STREAM_OPTION_KEYS = ["reasoning", "maxTokens", "temperature", "samplingParams", "sessionId", "cacheRetention", "toolChoice", "thinkingBudgets", "transport", "timeoutMs", "maxRetries"] as const;
export type StreamOptionKey = (typeof STREAM_OPTION_KEYS)[number];
export type WireStreamOptions = Partial<Pick<SimpleStreamOptions, StreamOptionKey>>;

export interface PiStreamParams {
	provider: string;
	id: string;
	messages: Message[];
	options: WireStreamOptions;
}

/**
 * An `AssistantMessageEvent` as it crosses the link: no `partial` (A rebuilds it), except on `start`, which carries
 * the initial empty reply. `*_start` events carry `block`, the new content block as B saw it then, since only the
 * partial would otherwise tell A a tool call's id and name, or a redacted thinking block's payload.
 */
export type WireEvent = { type: "keepalive" } | { type: "start"; partial: AssistantMessage } | WireUpdate | Extract<AssistantMessageEvent, { type: "done" | "error" }>;

type Update = Exclude<AssistantMessageEvent, { type: "start" | "done" | "error" }>;
export type WireUpdate = Update extends infer E ? (E extends { partial: AssistantMessage } ? Omit<E, "partial"> & { block?: AssistantMessage["content"][number] } : never) : never;

export interface MessagesParams {
	provider: string;
	id: string;
	/** `/v1/messages` or `/v1/messages/count_tokens`, with its query. */
	path: string;
	headers: Record<string, string>;
	body: string;
}

export type MessagesEvent = { type: "keepalive" } | { type: "head"; status: number; contentType: string } | { type: "data"; text: string };

/** Keeps only the whitelisted options, dropping undefined ones; anything else never reaches the other device. */
export function pickStreamOptions(options: unknown): WireStreamOptions {
	const out: Record<string, unknown> = {};
	if (!options || typeof options !== "object") return out;
	const src = options as Record<string, unknown>;
	for (const key of STREAM_OPTION_KEYS) if (src[key] !== undefined) out[key] = src[key];
	return out as WireStreamOptions;
}

export const deviceProviderId = (deviceId: string): string => `${DEVICE_PROVIDER_PREFIX}${deviceId}`;
export const isDeviceProvider = (provider: string): boolean => provider.startsWith(DEVICE_PROVIDER_PREFIX);
export const deviceIdOf = (provider: string): string | undefined => (isDeviceProvider(provider) ? provider.slice(DEVICE_PROVIDER_PREFIX.length) : undefined);

/** A's model id for one of B's models: `<B provider>/<B id>`. */
export const deviceModelId = (m: Pick<DeviceModel, "provider" | "id">): string => `${m.provider}/${m.id}`;

/** Splits A's model id back into B's provider and id (B's id may itself contain slashes). */
export function splitDeviceModelId(id: string): { provider: string; id: string } | undefined {
	const at = id.indexOf("/");
	return at > 0 && at < id.length - 1 ? { provider: id.slice(0, at), id: id.slice(at + 1) } : undefined;
}

/** The major part of a version ("1.7.0" -> "1"); A only uses a device whose PI has the same major version. */
export const majorOf = (version: string): string => version.trim().split(".")[0] ?? "";

const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);

/** One model from another device (its live `pi.models` answer or the cache), normalised; undefined when it is not one. */
export function parseDeviceModel(raw: unknown): DeviceModel | undefined {
	const m = raw as Record<string, unknown> | null;
	if (!m || typeof m !== "object" || typeof m.provider !== "string" || typeof m.id !== "string" || !m.provider || !m.id) return undefined;
	const cost = (m.cost ?? {}) as Record<string, unknown>;
	return {
		provider: m.provider,
		id: m.id,
		name: typeof m.name === "string" && m.name ? m.name : m.id,
		reasoning: m.reasoning === true,
		input: Array.isArray(m.input) ? m.input.filter((i): i is "text" | "image" => i === "text" || i === "image") : ["text"],
		contextWindow: num(m.contextWindow),
		maxTokens: num(m.maxTokens),
		cost: { input: num(cost.input), output: num(cost.output), cacheRead: num(cost.cacheRead), cacheWrite: num(cost.cacheWrite) },
		thinkingLevels: Array.isArray(m.thinkingLevels) ? m.thinkingLevels.filter((l): l is string => typeof l === "string") : [],
		credential: m.credential === "subscription" ? "subscription" : "apiKey",
		...(m.anthropic === true ? { anthropic: true } : {}),
	};
}
