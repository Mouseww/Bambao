// Claude Code on A using a model of B's gateway: real Agent SDK -> A's gateway relay -> device channel -> B -> B's
// gateway (a scripted fake model). B's key never leaves B.
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChatMessage, GatewayConfig, ModelInfo, SessionEvent } from "@bambao/protocol";
import { type Context, createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GatewayRelay, type RelayGateway } from "../src/agent/relay/gateway-relay.ts";
import { generateDeviceKey } from "../src/center-device-key.ts";
import { DeviceHub } from "../src/devices/device-hub.ts";
import { DeviceModels } from "../src/devices/device-models.ts";
import type { CachedDeviceModels } from "../src/devices/device-models-cache.ts";
import { deviceGateways, messagesGatewayOf, type MessagesLink } from "../src/devices/messages.ts";
import { type PiServeSource, registerPiServe } from "../src/devices/pi-serve.ts";
import { BambaoHost } from "../src/host.ts";
import { FakeCenter, FakeConn, until } from "./devices-fake-center.ts";
import { model, reply } from "./devices-pi-fakes.ts";
import { FakeLlm } from "./support/fake-llm.ts";

const llm = new FakeLlm();
const hubs: DeviceHub[] = [];
const stops: (() => void)[] = [];
let root: string;
let cwd: string;
let host: BambaoHost;
let link: MessagesLink;
let gateways: () => RelayGateway[];
let openB: (v: boolean) => void;
let events: { sessionId: string; event: SessionEvent }[] = [];

/** What B's subscription model was sent, and a model that runs a command first and then answers. */
const contexts: Context[] = [];
let overflow = false;
const subscriptionModel: PiServeSource["streamSimple"] = (_m, context) => {
	contexts.push(context);
	const out = createAssistantMessageEventStream();
	const done = context.messages.some((m) => m.role === "toolResult");
	const message = overflow
		? reply("", { stopReason: "error", errorMessage: "context_length_exceeded" })
		: done
			? reply("ran it on the subscription")
			: reply("", {
					api: "openai-codex-responses",
					provider: "codex",
					model: "gpt-sub",
					stopReason: "toolUse",
					content: [
						{ type: "thinking", thinking: "hm", thinkingSignature: "sealed" },
						{ type: "toolCall", id: "call_1|fc_1", name: "Bash", arguments: { command: "echo from-b" } },
					],
				});
	queueMicrotask(() => {
		if (!overflow) out.push({ type: "start", partial: message });
		if (overflow) out.push({ type: "error", reason: "error", error: message });
		else out.push({ type: "done", reason: message.stopReason as "stop" | "toolUse", message });
		out.end();
	});
	return out;
};

function makeHub(center: FakeCenter, sid: string) {
	const key = generateDeviceKey();
	center.keys.set(sid, key);
	let open = true;
	const hub = new DeviceHub({
		credentials: async () => ({ url: "wss://center.test/api/v1/devices/link", token: "t", sid, key }),
		signedIn: async () => true,
		isOpen: () => open,
		appVersion: "0.52.0",
		name: () => `PC-${sid}`,
		onChanged: () => {},
		factory: () => {
			const c = new FakeConn(sid);
			center.connect(c);
			return c;
		},
	});
	hubs.push(hub);
	return {
		hub,
		setOpen: (v: boolean) => {
			open = v;
			hub.openChanged();
		},
	};
}

const textOf = (m: ChatMessage): string => {
	const c = (m as { content: unknown }).content;
	if (typeof c === "string") return c;
	return Array.isArray(c) ? c.map((p: { text?: string }) => p.text ?? "").join("") : "";
};

beforeAll(async () => {
	await llm.start();
	llm.responder = (req) => (req.lastUser.includes("over the link") ? [{ type: "text", text: "answered by B's gateway" }] : undefined);

	// B: one Anthropic-format gateway, served to its other devices.
	const gatewaysOfB: GatewayConfig[] = [{ id: "gw", name: "B gw", format: "anthropic-messages", baseUrl: llm.baseUrl, auth: { type: "native" }, apiKey: "b-secret-key", models: [{ id: "fake-model", name: "Fake" }] }];
	const center = new FakeCenter();
	const a = makeHub(center, "sid-a");
	const b = makeHub(center, "sid-b");
	openB = b.setOpen;
	const big = { contextWindow: 200_000, maxTokens: 8000 };
	const models = [model("gw", "fake-model", big), model("codex", "gpt-sub", { ...big, api: "openai-codex-responses" })];
	stops.push(
		registerPiServe(b.hub, {
			version: () => "1.7.0",
			available: async () => models,
			hidden: () => [],
			isSubscription: (p) => p === "codex",
			thinkingLevels: () => ["off"],
			getModel: (p, id) => models.find((m) => m.provider === p && m.id === id),
			streamSimple: subscriptionModel,
			messagesGateway: (provider, id) => messagesGatewayOf(gatewaysOfB, provider, id),
		}),
	);

	// A: the list of B's models, and the gateways built from it.
	const cache: Record<string, CachedDeviceModels> = {};
	const deviceModels = new DeviceModels({
		hub: a.hub,
		cache: { read: async () => ({ ...cache }), put: async (id, e) => void (cache[id] = e), remove: async (id) => void delete cache[id] },
		piVersion: "1.7.0",
		apply: () => {},
		onChanged: () => {},
	});
	stops.push(() => deviceModels.stop());
	link = {
		status: (id) => deviceModels.status(id),
		request: (id, method, params, options) => a.hub.request(id, method, params, options),
		resetSession: (id) => a.hub.resetSession(id),
	};
	gateways = () => deviceGateways(deviceModels.specs(), link);
	await deviceModels.start();
	a.hub.start();
	b.hub.start();
	await until(() => gateways().length === 1);

	root = await mkdtemp(join(tmpdir(), "bambao-cc-device-"));
	cwd = join(root, "work");
	await mkdir(cwd);
	host = await BambaoHost.create({
		dataDir: join(root, "data"),
		cwd,
		builtinPlugins: [],
		listener: {
			event: (sessionId, event) => void events.push({ sessionId, event }),
			uiRequest: () => {},
			uiResolved: () => {},
			sessionsChanged: () => {},
			gatewaysChanged: () => {},
			pluginsChanged: () => {},
			pluginNotify: () => {},
		},
	});
	// The host's own hub talks to the real Center; give it the pair above instead.
	(host as unknown as { deviceGateways: () => RelayGateway[] }).deviceGateways = gateways;
}, 90_000);

afterAll(async () => {
	await host?.dispose();
	for (const s of stops.splice(0)) s();
	for (const h of hubs.splice(0)) h.stop();
	await llm.stop();
	if (root) await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

/** One request straight at A's relay, as a runtime would send it. */
async function ask(body: object): Promise<{ status: number; text: string }> {
	const relay = new GatewayRelay();
	await relay.start();
	try {
		const grant = relay.grant("s", "device:sid-b", () => gateways()[0]);
		const res = await fetch(`${grant.baseUrl}/v1/messages`, { method: "POST", headers: { "x-api-key": grant.token, "content-type": "application/json", "anthropic-version": "2023-06-01" }, body: JSON.stringify(body) });
		return { status: res.status, text: await res.text() };
	} finally {
		await relay.stop();
	}
}

const request = (id: string) => ({ model: id, max_tokens: 10, stream: true, messages: [{ role: "user", content: "over the link" }] });

describe("Claude Code with another device's model", { timeout: 180_000 }, () => {
	it("offers the device's Anthropic-format models, marked as that device's", async () => {
		const list = (await host.call("runtime.models", { runtime: "claude-code" })) as ModelInfo[];
		expect(list.find((m) => m.provider === "device:sid-b")).toMatchObject({ id: "gw/fake-model", name: "fake-model name", device: { id: "sid-b", name: "PC-sid-b" }, credential: "apiKey" });
	});

	it("runs a turn through B, which calls its gateway with its own key and model id", async () => {
		const created = await host.call("session.create", { cwd, runtime: "claude-code", model: { provider: "device:sid-b", id: "gw/fake-model" } });
		events = [];
		await host.call("chat.prompt", { sessionId: created.id, text: "over the link" });
		await until(() => events.some((e) => e.sessionId === created.id && e.event.type === "agent_settled"), 60_000);
		const snap = await host.call("session.open", { sessionId: created.id });
		expect(snap.messages.filter((m) => m.role === "assistant").map(textOf).join("")).toContain("answered by B's gateway");
		const sent = llm.requests.at(-1)!;
		expect((sent.body as { model: string }).model).toBe("fake-model");
		expect(sent.headers["x-api-key"]).toBe("b-secret-key");
		await host.call("session.delete", { sessionId: created.id });
	});

	it("says why when the model is not offered or the device is closed", async () => {
		expect(await ask(request("gw/other"))).toMatchObject({ status: 502, text: expect.stringContaining("does not offer the model gw/other") });
		openB(false);
		await until(() => link.status("sid-b") === "not_open");
		expect(await ask(request("gw/fake-model"))).toMatchObject({ status: 502, text: expect.stringContaining("is not open to your other devices") });
		openB(true);
	});

	it("offers a subscription model too, marked as one", async () => {
		const list = (await host.call("runtime.models", { runtime: "claude-code" })) as ModelInfo[];
		expect(list.find((m) => m.id === "codex/gpt-sub")).toMatchObject({ provider: "device:sid-b", credential: "subscription" });
	});

	it("translates a tool loop for a subscription model and hands B its own reply back", async () => {
		const created = await host.call("session.create", { cwd, runtime: "claude-code", model: { provider: "device:sid-b", id: "codex/gpt-sub" } });
		await host.call("permission.set", { sessionId: created.id, mode: "bypassPermissions" });
		events = [];
		contexts.length = 0;
		await host.call("chat.prompt", { sessionId: created.id, text: "run the command" });
		await until(() => events.some((e) => e.sessionId === created.id && e.event.type === "agent_settled"), 60_000);
		const snap = await host.call("session.open", { sessionId: created.id });
		expect(snap.messages.filter((m) => m.role === "assistant").map(textOf).join("")).toContain("ran it on the subscription");

		const [system] = contexts[0]!.messages;
		expect(system).toMatchObject({ role: "system" });
		expect((system as { toolsAdded: { name: string }[] }).toolsAdded.map((t) => t.name)).toContain("Bash");
		const last = contexts.at(-1)!.messages;
		const own = last.find((m) => m.role === "assistant")!;
		expect(own).toMatchObject({ provider: "codex", model: "gpt-sub", content: [{ type: "thinking", thinkingSignature: "sealed" }, { type: "toolCall", id: "call_1|fc_1" }] });
		const result = last.find((m) => m.role === "toolResult")!;
		expect(result).toMatchObject({ toolCallId: "call_1|fc_1", toolName: "Bash", isError: false });
		expect(JSON.stringify(result)).toContain("from-b");
		await host.call("session.delete", { sessionId: created.id });
	});

	it("reports a full context the way Claude Code understands", async () => {
		overflow = true;
		const res = await ask(request("codex/gpt-sub"));
		expect(res.status).toBe(400);
		expect(res.text).toContain("prompt is too long");
		overflow = false;
	});
});
