// Other devices' models for A's Claude Code. A model of one of B's Anthropic gateways: A's gateway relay hands the
// request to `gateway.messages`, B sends it there with its own key and streams the reply back. Any other model
// (subscription sign-in, OpenAI format): translated on A and asked through `pi.stream` (anthropic-bridge.ts).
// Free of the PI packages.
import type { GatewayConfig } from "@bambao/protocol";
import { gatewayAs, modelServes } from "@bambao/protocol";
import { type ForwardRequest, gatewayAuth, type RelayGateway, upstreamUrl } from "../agent/relay/gateway-relay.ts";
import { bridgeMessages } from "./anthropic-bridge.ts";
import { DELTA_FLUSH_MS } from "./coalesce.ts";
import type { RequestOptions } from "./peer-rpc.ts";
import { PeerRpcError } from "./peer-rpc.ts";
import type { DeviceProviderSpec } from "./pi-provider.ts";
import { deviceModelId, deviceProviderId, MESSAGES_METHOD, type MessagesEvent, type MessagesParams, PI_STREAM_METHOD, STREAM_IDLE_MS, type WireEvent } from "./pi-wire.ts";

const PATH = /^\/v1\/messages(\/count_tokens)?(\?[\w=&.%-]*)?$/;
/** Request headers that cross to B; everything else (keys, host, cookies) stays on A. */
const PASSED = /^(anthropic-[a-z-]+|content-type|accept|user-agent)$/;

// ---------- B ----------

/** B's gateway for one of its models, spoken as Anthropic Messages; undefined when it does not offer that. */
export function messagesGatewayOf(gateways: GatewayConfig[], provider: string, id: string): GatewayConfig | undefined {
	const g = gateways.find((x) => x.id === provider && x.enabled !== false);
	const model = g?.models.find((m) => m.id === id);
	return g && model && modelServes(model, "anthropic-messages") ? gatewayAs(g, "anthropic-messages") : undefined;
}

const passedHeaders = (headers: unknown): Record<string, string> =>
	Object.fromEntries(Object.entries((headers ?? {}) as Record<string, unknown>).filter((e): e is [string, string] => PASSED.test(e[0]) && typeof e[1] === "string"));

export function parseMessagesParams(params: unknown): MessagesParams {
	const p = (params ?? {}) as Record<string, unknown>;
	if (typeof p.provider !== "string" || typeof p.id !== "string" || typeof p.body !== "string" || typeof p.path !== "string" || !PATH.test(p.path)) {
		throw new PeerRpcError("bad_request", "Expected provider, id, a messages path and a body");
	}
	return { provider: p.provider, id: p.id, path: p.path, headers: passedHeaders(p.headers), body: p.body };
}

/** Sends the request to B's own gateway and streams the reply as events. `redact` cleans error bodies. */
export async function sendMessages(gateway: GatewayConfig, p: MessagesParams, signal: AbortSignal, emit: (e: MessagesEvent) => void, redact: (text: string) => string): Promise<void> {
	const body = JSON.stringify({ ...(JSON.parse(p.body) as object), model: p.id });
	const res = await fetch(upstreamUrl(gateway, new URL(p.path, "http://relay.local")), {
		method: "POST",
		headers: { ...p.headers, ...gatewayAuth(gateway) },
		body,
		signal,
		// The key must not follow a redirect to another host.
		redirect: "manual",
	});
	const failed = res.status >= 400;
	emit({ type: "head", status: res.status, contentType: res.headers.get("content-type") ?? "" });
	const decoder = new TextDecoder();
	let held = "";
	let timer: ReturnType<typeof setTimeout> | undefined;
	const flush = (): void => {
		if (timer) clearTimeout(timer);
		timer = undefined;
		if (held) emit({ type: "data", text: failed ? redact(held) : held });
		held = "";
	};
	try {
		for await (const chunk of res.body ?? []) {
			held += decoder.decode(chunk as Uint8Array, { stream: true });
			// Collected a while, so a fast reply stays under the Center's frame limit (see coalesce.ts).
			timer ??= setTimeout(flush, DELTA_FLUSH_MS);
		}
		held += decoder.decode();
	} finally {
		flush();
	}
}

// ---------- A ----------

/** What the device gateway needs from the hub. */
export interface MessagesLink {
	status(deviceId: string): "ready" | "offline" | "not_open";
	request(deviceId: string, method: string, params: unknown, options: RequestOptions): Promise<unknown>;
	resetSession(deviceId: string): void;
}

function failureText(err: unknown, device: string): string {
	const code = err instanceof PeerRpcError ? err.code : undefined;
	if (code === "not_open") return `${device} is not open to your other devices`;
	if (code === "device_offline" || code === "timeout" || code === "handshake_timeout" || code === "unknown_device" || code === "signed_out") return `${device} is offline`;
	if (code === "model_not_found") return `${device} no longer offers this model`;
	if (code === "busy") return `${device} is busy`;
	return `${device}: ${err instanceof Error ? err.message : String(err)}`;
}

async function forward(spec: DeviceProviderSpec, link: MessagesLink, idleMs: number, request: ForwardRequest): Promise<void> {
	const asked = String((JSON.parse(request.body) as { model?: unknown }).model ?? "");
	// Claude Code also names models on its own (side requests, sub-agents): those come without B's provider.
	const model = spec.models.find((m) => deviceModelId(m) === asked) ?? spec.models.find((m) => m.id === asked);
	if (!model) throw new Error(`${spec.name} does not offer the model ${asked}`);
	if (spec.incompatible) throw new Error(`${spec.name} runs a different major version of PI; update both devices`);
	const status = link.status(spec.deviceId);
	if (status !== "ready") throw new Error(failureText(new PeerRpcError(status === "not_open" ? "not_open" : "device_offline"), spec.name));

	/** One call on the device with no fixed deadline, given up when nothing (keepalives included) arrives for a while. */
	const call = async (method: string, params: unknown, onEvent: (data: unknown) => void): Promise<unknown> => {
		const quiet = new AbortController();
		let idle: ReturnType<typeof setTimeout> | undefined;
		const touch = (): void => {
			if (idle) clearTimeout(idle);
			idle = setTimeout(() => {
				link.resetSession(spec.deviceId);
				quiet.abort();
			}, idleMs);
		};
		touch();
		try {
			return await link.request(spec.deviceId, method, params, {
				noTimeout: true,
				signal: AbortSignal.any([request.signal, quiet.signal]),
				onEvent: (data) => {
					touch();
					onEvent(data);
				},
			});
		} catch (err) {
			throw new Error(quiet.signal.aborted ? `${spec.name} stopped answering` : failureText(err, spec.name));
		} finally {
			if (idle) clearTimeout(idle);
		}
	};

	// Anything but an Anthropic gateway of B's is translated here and asked as a PI request.
	if (!model.anthropic) return bridgeMessages(model, spec.deviceId, request, (params, onEvent) => call(PI_STREAM_METHOD, params, (data) => onEvent(data as WireEvent)));
	const params: MessagesParams = { provider: model.provider, id: model.id, path: request.path, headers: passedHeaders(request.headers), body: request.body };
	await call(MESSAGES_METHOD, params, (data) => {
		const e = data as MessagesEvent;
		if (e.type === "head") request.onHead(e.status, e.contentType);
		else if (e.type === "data") request.onData(e.text);
	});
}

/** One gateway per device with models, under the same ids its PI provider uses. */
export function deviceGateways(specs: readonly DeviceProviderSpec[], link: MessagesLink, idleMs = STREAM_IDLE_MS): RelayGateway[] {
	return specs.flatMap((spec) => {
		if (!spec.models.length) return [];
		return [
			{
				id: deviceProviderId(spec.deviceId),
				name: spec.name || spec.deviceId,
				format: "anthropic-messages",
				// Never called: the relay hands the request to `forward`.
				baseUrl: "http://device.invalid",
				auth: { type: "none" },
				models: spec.models.map((m) => ({
					id: deviceModelId(m),
					name: m.name,
					reasoning: m.reasoning,
					vision: m.input.includes("image"),
					...(m.contextWindow ? { contextWindow: m.contextWindow } : {}),
					...(m.maxTokens ? { maxTokens: m.maxTokens } : {}),
					cost: m.cost,
				})),
				forward: (request) => forward(spec, link, idleMs, request),
				credentials: new Map(spec.models.map((m) => [deviceModelId(m), m.credential])),
			} satisfies RelayGateway,
		];
	});
}
