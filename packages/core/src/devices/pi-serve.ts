// B's side of "use my other device's PI models" (docs/own-device-models-phase2.md §1): the `pi.models` and
// `pi.stream` peer methods. B calls the model with its own credentials and streams the events back; the work shows
// in B's "running for other devices" register. Type-only towards PI, so it loads where PI is not installed.
import type { Api, AssistantMessage, AssistantMessageEvent, AssistantMessageEventStream, Context, Message, Model, SimpleStreamOptions } from "@earendil-works/pi-ai";
import type { InboundSession } from "./device-hub.ts";
import { type PeerCallContext, type PeerMethod, PeerRpcError } from "./peer-rpc.ts";
import {
	type DeviceModel,
	isDeviceProvider,
	KEEPALIVE_INTERVAL_MS,
	MAX_STREAMS_PER_PEER,
	PI_MODELS_METHOD,
	PI_STREAM_METHOD,
	type PiModelsResult,
	type PiStreamParams,
	pickStreamOptions,
	type WireEvent,
} from "./pi-wire.ts";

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
}

/** The part of DeviceHub the serving side needs. */
export interface PiServeHub {
	register(method: string, def: PeerMethod): () => void;
	serve(entry: InboundSession): () => void;
}

export interface PiServeOptions {
	keepaliveMs?: number;
	lingerMs?: number;
	maxStreams?: number;
	log?: (msg: string) => void;
}

export function toDeviceModel(m: Model<Api>, source: Pick<PiServeSource, "isSubscription" | "thinkingLevels">): DeviceModel {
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
	};
}

/** B's models other devices may use: what is available, minus hidden ones and other devices' (no A->B->A loops). */
export async function listDeviceModels(source: PiServeSource): Promise<PiModelsResult> {
	const hidden = new Set(source.hidden());
	const models = (await source.available()).filter((m) => !isDeviceProvider(m.provider) && !hidden.has(`${m.provider}/${m.id}`));
	return { piVersion: source.version(), models: models.map((m) => toDeviceModel(m, source)) };
}

/** An event as it crosses the link (see `WireEvent`). */
export function toWireEvent(e: AssistantMessageEvent): WireEvent {
	if (e.type === "start" || e.type === "done" || e.type === "error") return e;
	const { partial, ...rest } = e;
	if (e.type === "text_start" || e.type === "thinking_start" || e.type === "toolcall_start") {
		const block = partial.content[e.contentIndex];
		return (block ? { ...rest, block } : rest) as WireEvent;
	}
	return rest as WireEvent;
}

function parseStreamParams(params: unknown): PiStreamParams {
	const p = (params ?? {}) as Record<string, unknown>;
	if (typeof p.provider !== "string" || typeof p.id !== "string" || !Array.isArray(p.messages)) throw new PeerRpcError("bad_request", "Expected provider, id and messages");
	return { provider: p.provider, id: p.id, messages: p.messages as Message[], options: pickStreamOptions(p.options) };
}

function failure(model: Model<Api>, err: unknown, aborted: boolean): AssistantMessage {
	return {
		role: "assistant",
		content: [],
		api: model.api,
		provider: model.provider,
		model: model.id,
		usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
		stopReason: aborted ? "aborted" : "error",
		errorMessage: err instanceof Error ? err.message : String(err),
		timestamp: Date.now(),
	};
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

/** Adds `pi.models` and `pi.stream` to the hub; the returned function removes them. */
export function registerPiServe(hub: PiServeHub, source: PiServeSource, opts: PiServeOptions = {}): () => void {
	const tracker = new ServingTracker(hub, opts.lingerMs ?? SERVING_LINGER_MS);
	const maxStreams = opts.maxStreams ?? MAX_STREAMS_PER_PEER;
	const stream = async (params: unknown, ctx: PeerCallContext): Promise<AssistantMessage> => {
		const p = parseStreamParams(params);
		const model = isDeviceProvider(p.provider) ? undefined : source.getModel(p.provider, p.id);
		if (!model || isDeviceProvider(model.provider)) throw new PeerRpcError("model_not_found", `${p.provider}/${p.id}`);
		if (tracker.running(ctx.peerId) >= maxStreams) throw new PeerRpcError("busy", "Too many streams at once");
		const end = tracker.begin(ctx.peerId, p.options.sessionId ?? "", model.name);
		const keepalive = setInterval(() => ctx.emit({ type: "keepalive" } satisfies WireEvent), opts.keepaliveMs ?? KEEPALIVE_INTERVAL_MS);
		keepalive.unref?.();
		try {
			const events = source.streamSimple(model, { messages: p.messages }, { ...p.options, signal: ctx.signal });
			for await (const e of events) ctx.emit(toWireEvent(e));
			return await events.result();
		} catch (err) {
			// The caller always gets a normal ending: an error event and an error message, never a failed request.
			opts.log?.(`[devices] pi.stream for ${ctx.peerId} failed: ${String(err)}`);
			const message = failure(model, err, ctx.signal.aborted);
			ctx.emit({ type: "error", reason: message.stopReason as "aborted" | "error", error: message } satisfies WireEvent);
			return message;
		} finally {
			clearInterval(keepalive);
			end();
		}
	};
	const offModels = hub.register(PI_MODELS_METHOD, { handler: () => listDeviceModels(source) });
	const offStream = hub.register(PI_STREAM_METHOD, { handler: stream });
	return () => {
		offModels();
		offStream();
		tracker.dispose();
	};
}
