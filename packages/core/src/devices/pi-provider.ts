// A's side of "use my other device's PI models" (docs/own-device-models-phase2.md §2): one native PI provider per
// device. A's agent loop, tools and history stay on A; only the model request goes through the device channel to B,
// which calls the model with its own credentials and streams the events back.
import {
	type Api,
	type AssistantMessage,
	type AssistantMessageEvent,
	type AssistantMessageEventStream,
	createAssistantMessageEventStream,
	createProvider,
	type Model,
	type Provider,
	type SimpleStreamOptions,
	type TranscriptContext,
} from "@earendil-works/pi-ai";
import { AppError, encodeError, type ErrorCode } from "@bambao/protocol";
import { PartialBuilder } from "./partial.ts";
import { PeerRpcError } from "./peer-rpc.ts";
import { DEVICE_API, type DeviceModel, deviceModelId, deviceProviderId, type PiStreamParams, pickStreamOptions, splitDeviceModelId, STREAM_IDLE_MS, type WireEvent, type WireUpdate } from "./pi-wire.ts";

export type DeviceStatus = "ready" | "offline" | "not_open";

/** How A reaches the devices (the DeviceHub, in the host). */
export interface DeviceLink {
	status(deviceId: string): DeviceStatus;
	/** Runs `pi.stream` on the device with no fixed deadline; rejects with a PeerRpcError. */
	stream(deviceId: string, params: PiStreamParams, opts: { signal: AbortSignal; onEvent: (data: unknown) => void }): Promise<unknown>;
	/** Drops the E2E session with the device (it went quiet); the next request handshakes again. */
	resetSession(deviceId: string): void;
}

export interface DeviceProviderSpec {
	deviceId: string;
	name: string;
	models: DeviceModel[];
	/** The device's PI has another major version: its models stay listed (sessions keep them), requests fail. */
	incompatible?: boolean;
}

export interface DeviceProviderOptions {
	idleMs?: number;
	offlineWaitMs?: number;
}

/** A device (or this one's own link) that reads as offline is often just reconnecting: a request waits this long for it. */
export const OFFLINE_WAIT_MS = 15_000;
const OFFLINE_POLL_MS = 250;

const LEVELS = ["minimal", "low", "medium", "high", "xhigh", "max"] as const;
/** A fresh zero usage each time, so no two messages share (and can change) one object. */
const zeroUsage = (): AssistantMessage["usage"] => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } });

/** B's thinking levels as a PI level map, so A clamps a session's level the way B's model would. */
function levelMap(levels: readonly string[]): Record<string, string | null> {
	const map: Record<string, string | null> = {};
	for (const l of LEVELS) {
		if (!levels.includes(l)) map[l] = null;
		else if (l === "xhigh" || l === "max") map[l] = l;
	}
	return map;
}

/** One of B's models as a model of A's provider for that device. */
export function toPiModel(deviceId: string, m: DeviceModel): Model<Api> {
	return {
		id: deviceModelId(m),
		name: m.name,
		api: DEVICE_API,
		provider: deviceProviderId(deviceId),
		baseUrl: `device://${deviceId}`,
		reasoning: m.reasoning,
		input: [...m.input],
		contextWindow: m.contextWindow,
		maxTokens: m.maxTokens,
		cost: { ...m.cost },
		...(m.reasoning ? { thinkingLevelMap: levelMap(m.thinkingLevels) } : {}),
	} as Model<Api>;
}

/** A device's failure as the app's localisable text. */
function failureText(code: ErrorCode, device: string): string {
	return encodeError(new AppError(code, { device }));
}

/** Maps a peer RPC failure to the text the user sees. */
export function peerErrorText(err: unknown, device: string): string {
	const code = err instanceof PeerRpcError ? err.code : undefined;
	if (code === "not_open") return failureText("deviceModelNotOpen", device);
	if (code === "device_offline" || code === "timeout" || code === "handshake_timeout" || code === "unknown_device" || code === "signed_out") return failureText("deviceModelOffline", device);
	if (code === "model_not_found") return failureText("deviceModelGone", device);
	if (code === "busy") return failureText("deviceModelBusy", device);
	return err instanceof Error ? err.message : String(err);
}

const isUpdate = (e: WireEvent): e is WireUpdate => e.type !== "keepalive" && e.type !== "start" && e.type !== "done" && e.type !== "error";

/** Streams one request through the device; returns at once, events follow. */
export function streamFromDevice(spec: Pick<DeviceProviderSpec, "deviceId" | "name" | "incompatible">, link: DeviceLink, model: Model<Api>, context: TranscriptContext, options: SimpleStreamOptions | undefined, idleMs = STREAM_IDLE_MS, offlineWaitMs = OFFLINE_WAIT_MS): AssistantMessageEventStream {
	const out = createAssistantMessageEventStream();
	const rewrite = (m: AssistantMessage): AssistantMessage => ({ ...m, provider: model.provider, model: model.id, api: DEVICE_API });
	const empty = (): AssistantMessage => ({ role: "assistant", content: [], api: DEVICE_API, provider: model.provider, model: model.id, usage: zeroUsage(), stopReason: "pending", timestamp: Date.now() });
	let builder: PartialBuilder | undefined;
	let finished = false;
	let idle: ReturnType<typeof setTimeout> | undefined;
	let waiting: ReturnType<typeof setTimeout> | undefined;
	const controller = new AbortController();
	const signal = options?.signal;

	const finish = (e: Extract<AssistantMessageEvent, { type: "done" | "error" }>): void => {
		if (finished) return;
		finished = true;
		if (idle) clearTimeout(idle);
		if (waiting) clearTimeout(waiting);
		signal?.removeEventListener("abort", onAbort);
		// The request is over either way; if B's answer never comes, it must not stay pending on the link.
		controller.abort();
		out.push(e);
		out.end();
	};
	const fail = (errorMessage: string, reason: "error" | "aborted" = "error"): void => {
		if (finished) return;
		finish({ type: "error", reason, error: { ...(builder?.message ?? empty()), stopReason: reason, errorMessage } });
	};
	const onAbort = (): void => {
		fail("Request was aborted", "aborted");
		controller.abort();
	};
	const touch = (): void => {
		if (idle) clearTimeout(idle);
		idle = setTimeout(() => {
			// Nothing at all for too long, keepalives included: the link is dead, and so is the session over it.
			fail(failureText("deviceModelOffline", spec.name));
			controller.abort();
			link.resetSession(spec.deviceId);
		}, idleMs);
		idle.unref?.();
	};
	const onEvent = (data: unknown): void => {
		if (finished || !data || typeof data !== "object") return;
		touch();
		const e = data as WireEvent;
		if (e.type === "keepalive") return;
		if (e.type === "start") {
			// One start per reply; a repeated one would throw away what was built so far.
			if (builder) return;
			builder = new PartialBuilder(rewrite(e.partial));
			return out.push({ type: "start", partial: builder.message });
		}
		if (e.type === "done") return finish({ type: "done", reason: e.reason, message: rewrite(e.message) });
		if (e.type === "error") return finish({ type: "error", reason: e.reason, error: rewrite(e.error) });
		if (!isUpdate(e)) return;
		if (!builder) {
			// Updates never come before start; if one does, start from an empty reply rather than drop it.
			builder = new PartialBuilder(empty());
			out.push({ type: "start", partial: builder.message });
		}
		const { block: _block, ...event } = e;
		out.push({ ...event, partial: builder.apply(e) } as AssistantMessageEvent);
	};

	const target = splitDeviceModelId(model.id);
	const send = ({ provider, id }: NonNullable<typeof target>): void => {
		touch();
		const params: PiStreamParams = { provider, id, messages: context.messages, options: pickStreamOptions(options) };
		link.stream(spec.deviceId, params, { signal: controller.signal, onEvent }).then(
			(result) => {
				if (finished) return;
				const m = result as AssistantMessage | null;
				if (!m || typeof m !== "object" || !Array.isArray(m.content)) return fail("The device sent no reply");
				if (m.stopReason === "error" || m.stopReason === "aborted") return finish({ type: "error", reason: m.stopReason, error: rewrite(m) });
				finish({ type: "done", reason: m.stopReason === "pending" ? "stop" : m.stopReason, message: rewrite(m) });
			},
			(err: unknown) => fail(peerErrorText(err, spec.name)),
		);
	};
	const sendWhenReady = (to: NonNullable<typeof target>, deadline: number): void => {
		const status = link.status(spec.deviceId);
		if (status === "ready") return send(to);
		if (status === "offline" && Date.now() < deadline) {
			waiting = setTimeout(() => sendWhenReady(to, deadline), OFFLINE_POLL_MS);
			return;
		}
		fail(failureText(status === "not_open" ? "deviceModelNotOpen" : "deviceModelOffline", spec.name));
	};

	if (signal?.aborted) fail("Request was aborted", "aborted");
	else if (spec.incompatible) fail(failureText("deviceModelVersion", spec.name));
	else if (!target) fail(failureText("deviceModelGone", spec.name));
	else {
		signal?.addEventListener("abort", onAbort, { once: true });
		sendWhenReady(target, Date.now() + offlineWaitMs);
	}
	return out;
}

/** The PI provider standing for one device: `device:<id>`, ambient auth so it counts as configured at once. */
export function createDeviceProvider(spec: DeviceProviderSpec, link: DeviceLink, opts: DeviceProviderOptions = {}): Provider {
	const stream = (model: Model<Api>, context: TranscriptContext, options?: SimpleStreamOptions): AssistantMessageEventStream => streamFromDevice(spec, link, model, context, options, opts.idleMs, opts.offlineWaitMs);
	return createProvider({
		id: deviceProviderId(spec.deviceId),
		name: spec.name || spec.deviceId,
		baseUrl: `device://${spec.deviceId}`,
		auth: { apiKey: { name: `${spec.name || spec.deviceId} (Bambao device)`, resolve: async () => ({ auth: { apiKey: "device" }, source: "Bambao device" }) } },
		models: spec.models.map((m) => toPiModel(spec.deviceId, m)),
		api: { stream, streamSimple: stream },
	});
}
