// B's side of "use my other device's PI models" (docs/own-device-models-phase2.md §1): the `pi.models` and
// `pi.stream` peer methods. B calls the model with its own credentials and streams the events back; the work shows
// in B's "running for other devices" register. Type-only towards PI, so it loads where PI is not installed.
import type { Api, AssistantMessage, AssistantMessageEvent, AssistantMessageEventStream, Context, Message, Model, SimpleStreamOptions } from "@earendil-works/pi-ai";
import { coalesceDeltas } from "./coalesce.ts";
import type { GatewayConfig } from "@bambao/protocol";
import type { HubEvent, InboundSession } from "./device-hub.ts";
import { parseMessagesParams, sendMessages } from "./messages.ts";
import { type PeerCallContext, type PeerMethod, PeerRpcError } from "./peer-rpc.ts";
import { cleanMessage, redactText, sanitizeStreamOptions } from "./pi-sanitize.ts";
import { type DeviceModel, isDeviceProvider, KEEPALIVE_INTERVAL_MS, MAX_STREAMS_PER_PEER, MESSAGES_METHOD, type MessagesEvent, PI_MODELS_METHOD, PI_STREAM_METHOD, type PiModelsResult, UPSTREAM_IDLE_MS, type WireEvent } from "./pi-wire.ts";

/** A peer's entry in the serving register stays this long after its last stream ends (no flicker between turns). */
export const SERVING_LINGER_MS = 5 * 60_000;

/** What B's PI runtime offers to the serving side. */
export interface PiServeSource {
	version: () => string;
	available: () => Promise<readonly Model<Api>[]>;
	/** `provider/id` keys the user hid. */
	hidden: () => readonly string[];
	isSubscription: (provider: string) => boolean;
	thinkingLevels: (model: Model<Api>) => string[];
	getModel: (provider: string, id: string) => Model<Api> | undefined;
	streamSimple: (model: Model<Api>, context: Context, options: SimpleStreamOptions) => AssistantMessageEventStream;
	/** The gateway that serves this model as Anthropic Messages, when there is one. */
	messagesGateway?: (provider: string, id: string) => GatewayConfig | undefined;
}

/** The part of DeviceHub the serving side needs. */
export interface PiServeHub {
	register(method: string, def: PeerMethod): () => void;
	serve(entry: InboundSession): () => void;
	/** Hub events; a `closed` one (the open switch turned off) stops every running stream. */
	subscribe?(listener: (e: HubEvent) => void): () => void;
}

export interface PiServeOptions {
	keepaliveMs?: number;
	/** How long the upstream may stay silent before B gives up on the request. */
	upstreamIdleMs?: number;
	lingerMs?: number;
	maxStreams?: number;
	log?: (msg: string) => void;
}

export function toDeviceModel(m: Model<Api>, source: Pick<PiServeSource, "isSubscription" | "thinkingLevels" | "messagesGateway">): DeviceModel {
	const cost = m.cost ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
	return {
		provider: m.provider,
		id: m.id,
		name: m.name,
		reasoning: Boolean(m.reasoning),
		input: Array.isArray(m.input) ? [...m.input] : ["text"],
		contextWindow: m.contextWindow,
		maxTokens: m.maxTokens,
		cost: { input: cost.input, output: cost.output, cacheRead: cost.cacheRead, cacheWrite: cost.cacheWrite },
		thinkingLevels: source.thinkingLevels(m),
		credential: source.isSubscription(m.provider) ? "subscription" : "apiKey",
		...(source.messagesGateway?.(m.provider, m.id) ? { anthropic: true } : {}),
	};
}

/** B's models other devices may use: what is available, minus hidden ones and other devices' (no A->B->A loops). */
async function offeredModels(source: PiServeSource): Promise<Model<Api>[]> {
	const hidden = new Set(source.hidden());
	return (await source.available()).filter((m) => !isDeviceProvider(m.provider) && !hidden.has(`${m.provider}/${m.id}`));
}

export async function listDeviceModels(source: PiServeSource): Promise<PiModelsResult> {
	const models = await offeredModels(source);
	return { piVersion: source.version(), models: models.map((m) => toDeviceModel(m, source)) };
}

/** The model a peer asked for, only when `pi.models` would list it (same predicate, so no model is reachable by name alone). */
async function offeredModel(source: PiServeSource, provider: string, id: string): Promise<Model<Api> | undefined> {
	if (isDeviceProvider(provider)) return undefined;
	const model = source.getModel(provider, id);
	if (!model || isDeviceProvider(model.provider)) return undefined;
	return (await offeredModels(source)).some((m) => m.provider === provider && m.id === id) ? model : undefined;
}

/** An event as it crosses the link (see `WireEvent`); replies go through `cleanMessage`. */
export function toWireEvent(e: AssistantMessageEvent): WireEvent {
	if (e.type === "start") return { type: "start", partial: cleanMessage(e.partial) };
	if (e.type === "done") return { type: "done", reason: e.reason, message: cleanMessage(e.message) };
	if (e.type === "error") return { type: "error", reason: e.reason, error: cleanMessage(e.error) };
	const { partial, ...rest } = e;
	if (e.type === "text_start" || e.type === "thinking_start" || e.type === "toolcall_start") {
		const block = partial.content[e.contentIndex];
		return (block ? { ...rest, block } : rest) as WireEvent;
	}
	return rest as WireEvent;
}

interface StreamRequest {
	provider: string;
	id: string;
	messages: Message[];
	/** As the peer sent them; `sanitizeStreamOptions` makes B's copy once the model is known. */
	options: unknown;
}

function parseStreamParams(params: unknown): StreamRequest {
	const p = (params ?? {}) as Record<string, unknown>;
	if (typeof p.provider !== "string" || typeof p.id !== "string" || !Array.isArray(p.messages)) throw new PeerRpcError("bad_request", "Expected provider, id and messages");
	return { provider: p.provider, id: p.id, messages: p.messages as Message[], options: p.options };
}

const errorText = (err: unknown): string => redactText(err instanceof Error ? err.message : String(err));

function failure(model: Model<Api>, err: unknown, aborted: boolean): AssistantMessage {
	return {
		role: "assistant",
		content: [],
		api: model.api,
		provider: model.provider,
		model: model.id,
		usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
		stopReason: aborted ? "aborted" : "error",
		errorMessage: errorText(err),
		timestamp: Date.now(),
	};
}

/** Why B stopped a stream itself: the caller cancelled, the upstream went quiet, or the open switch turned off. */
type StopKind = "aborted" | "idle" | "closed";

class StreamStop extends Error {
	readonly kind: StopKind;
	constructor(kind: StopKind) {
		super(kind === "idle" ? "The model sent nothing for too long" : kind === "closed" ? "This device is no longer open to your other devices" : "Request was aborted");
		this.kind = kind;
	}
}

interface PeerServing {
	running: number;
	/** Session key ("" for requests without a session id) -> its register entry. */
	sessions: Map<string, { since: number; models: string[]; remove: () => void }>;
	linger?: ReturnType<typeof setTimeout>;
}

/** Which devices B is running models for: one register entry per (device, session), kept a while after the last stream. */
class ServingTracker {
	private readonly peers = new Map<string, PeerServing>();
	private readonly hub: PiServeHub;
	private readonly lingerMs: number;
	constructor(hub: PiServeHub, lingerMs: number) {
		this.hub = hub;
		this.lingerMs = lingerMs;
	}

	running(peerId: string): number {
		return this.peers.get(peerId)?.running ?? 0;
	}

	/** Records a stream starting; the returned function records it ending. */
	begin(peerId: string, sessionKey: string, modelName: string): () => void {
		const peer: PeerServing = this.peers.get(peerId) ?? { running: 0, sessions: new Map() };
		this.peers.set(peerId, peer);
		if (peer.linger) clearTimeout(peer.linger);
		peer.linger = undefined;
		peer.running++;
		const cur = peer.sessions.get(sessionKey);
		if (!cur || !cur.models.includes(modelName)) {
			cur?.remove();
			const since = cur?.since ?? Date.now();
			const models = [...(cur?.models ?? []), modelName];
			const remove = this.hub.serve({ deviceId: peerId, models, since, end: () => this.forget(peerId) });
			peer.sessions.set(sessionKey, { since, models, remove });
		}
		let ended = false;
		return () => {
			if (ended || this.peers.get(peerId) !== peer) return;
			ended = true;
			peer.running--;
			if (peer.running > 0) return;
			peer.linger = setTimeout(() => this.forget(peerId), this.lingerMs);
			peer.linger.unref?.();
		};
	}

	/** Drops the peer's entries (linger over, or the user disconnected it). */
	forget(peerId: string): void {
		const peer = this.peers.get(peerId);
		if (!peer) return;
		this.peers.delete(peerId);
		if (peer.linger) clearTimeout(peer.linger);
		for (const s of peer.sessions.values()) s.remove();
	}

	dispose(): void {
		for (const id of [...this.peers.keys()]) this.forget(id);
	}
}

/** Adds `pi.models`, `pi.stream` and `gateway.messages` to the hub; the returned function removes them. */
export function registerPiServe(hub: PiServeHub, source: PiServeSource, opts: PiServeOptions = {}): () => void {
	const tracker = new ServingTracker(hub, opts.lingerMs ?? SERVING_LINGER_MS);
	const maxStreams = opts.maxStreams ?? MAX_STREAMS_PER_PEER;
	/** One stop function per running stream, so closing the open switch can end them all. */
	const running = new Set<(kind: StopKind) => void>();

	/**
	 * B's own signal for one served request: the caller's cancel, upstream silence or the open switch abort it, and
	 * `stopped` rejects so the handler leaves at once even if the provider ignores the signal. Also sends keepalives.
	 */
	const guard = (ctx: PeerCallContext) => {
		const local = new AbortController();
		let stopKind: StopKind | undefined;
		let rejectStop: (err: unknown) => void = () => {};
		const stopped = new Promise<never>((_, reject) => (rejectStop = reject));
		stopped.catch(() => undefined);
		const stop = (kind: StopKind): void => {
			if (stopKind) return;
			stopKind = kind;
			local.abort();
			rejectStop(new StreamStop(kind));
		};
		const onAbort = (): void => stop("aborted");
		let idle: ReturnType<typeof setTimeout> | undefined;
		const touch = (): void => {
			if (idle) clearTimeout(idle);
			idle = setTimeout(() => stop("idle"), opts.upstreamIdleMs ?? UPSTREAM_IDLE_MS);
			idle.unref?.();
		};
		running.add(stop);
		ctx.signal.addEventListener("abort", onAbort, { once: true });
		if (ctx.signal.aborted) stop("aborted");
		touch();
		const keepalive = setInterval(() => ctx.emit({ type: "keepalive" } satisfies WireEvent), opts.keepaliveMs ?? KEEPALIVE_INTERVAL_MS);
		keepalive.unref?.();
		const dispose = (): void => {
			running.delete(stop);
			ctx.signal.removeEventListener("abort", onAbort);
			if (idle) clearTimeout(idle);
			clearInterval(keepalive);
		};
		return { signal: local.signal, stopped, touch, dispose, stopKind: () => stopKind };
	};

	const admit = async (ctx: PeerCallContext, provider: string, id: string): Promise<Model<Api>> => {
		const model = await offeredModel(source, provider, id);
		if (!model) throw new PeerRpcError("model_not_found", `${provider}/${id}`);
		if (tracker.running(ctx.peerId) >= maxStreams) throw new PeerRpcError("busy", "Too many streams at once");
		return model;
	};
	const closed = (): PeerRpcError => new PeerRpcError("not_open", "This device is no longer open to your other devices");

	const stream = async (params: unknown, ctx: PeerCallContext): Promise<AssistantMessage> => {
		const p = parseStreamParams(params);
		const model = await admit(ctx, p.provider, p.id);
		const options = sanitizeStreamOptions(p.options, model);
		const end = tracker.begin(ctx.peerId, options.sessionId ?? "", model.name);
		const watch = guard(ctx);
		const out = coalesceDeltas((e) => ctx.emit(e));
		let iterator: AsyncIterator<AssistantMessageEvent> | undefined;
		try {
			const events = source.streamSimple(model, { messages: p.messages }, { ...options, signal: watch.signal });
			iterator = events[Symbol.asyncIterator]();
			for (;;) {
				const next = await Promise.race([iterator.next(), watch.stopped]);
				if (next.done) break;
				watch.touch();
				out.push(toWireEvent(next.value));
			}
			return cleanMessage(await Promise.race([events.result(), watch.stopped]));
		} catch (err) {
			const stopKind = watch.stopKind();
			if (stopKind === "closed") throw closed();
			// The caller always gets a normal ending: an error event and an error message, never a failed request.
			const cause = stopKind ? new StreamStop(stopKind) : err;
			opts.log?.(`[devices] pi.stream for ${ctx.peerId} failed: ${errorText(cause)}`);
			const message = failure(model, cause, stopKind === "aborted" || (!stopKind && ctx.signal.aborted));
			out.push({ type: "error", reason: message.stopReason as "aborted" | "error", error: message });
			return message;
		} finally {
			out.flush();
			watch.dispose();
			end();
			// A stream left behind is told to stop; never waited for, it may not answer.
			if (watch.stopKind()) void Promise.resolve(iterator?.return?.()).catch(() => undefined);
		}
	};

	const messages = async (params: unknown, ctx: PeerCallContext): Promise<null> => {
		const p = parseMessagesParams(params);
		const model = await admit(ctx, p.provider, p.id);
		const gateway = source.messagesGateway?.(p.provider, p.id);
		if (!gateway) throw new PeerRpcError("model_not_found", `${p.provider}/${p.id}`);
		const end = tracker.begin(ctx.peerId, "", model.name);
		const watch = guard(ctx);
		const emit = (e: MessagesEvent): void => {
			watch.touch();
			ctx.emit(e);
		};
		try {
			await Promise.race([sendMessages(gateway, p, watch.signal, emit, redactText), watch.stopped]);
			return null;
		} catch (err) {
			const stopKind = watch.stopKind();
			if (stopKind === "closed") throw closed();
			const cause = stopKind ? new StreamStop(stopKind) : err;
			opts.log?.(`[devices] gateway.messages for ${ctx.peerId} failed: ${errorText(cause)}`);
			throw new PeerRpcError("upstream_error", errorText(cause));
		} finally {
			watch.dispose();
			end();
		}
	};
	const offModels = hub.register(PI_MODELS_METHOD, { handler: () => listDeviceModels(source) });
	const offStream = hub.register(PI_STREAM_METHOD, { handler: stream });
	const offMessages = hub.register(MESSAGES_METHOD, { handler: messages });
	const offHub = hub.subscribe?.((e) => {
		if (e.type === "closed") for (const stop of [...running]) stop("closed");
	});
	return () => {
		offModels();
		offStream();
		offMessages();
		offHub?.();
		tracker.dispose();
	};
}
