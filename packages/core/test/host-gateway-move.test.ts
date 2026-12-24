// A gateway can move while a chat is open: the managed gateway sits behind a loopback signing proxy whose port
// changes on every start, and a chat reopened before the Center sync finishes still holds last run's address.
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { GatewayConfig } from "@bambao/protocol";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { BambaoHost } from "../src/host.ts";

const AGENT_DIR_ENV = "PI_CODING_AGENT_DIR";

let root: string;
let cwd: string;
let host: BambaoHost;
let server: Server;
const events: string[] = [];
const previous = { agentDir: process.env[AGENT_DIR_ENV], center: process.env.BAMBAO_CENTER_URL };

const gateway = (baseUrl: string): GatewayConfig => ({
	id: "moving",
	name: "Moving",
	format: "openai-completions",
	baseUrl,
	auth: { type: "native" },
	apiKey: "k",
	models: [{ id: "m" }],
	enabled: true,
});

beforeAll(async () => {
	root = await mkdtemp(join(tmpdir(), "bambao-move-"));
	cwd = join(root, "work");
	await mkdir(cwd);
	process.env[AGENT_DIR_ENV] = join(root, "agent");
	process.env.BAMBAO_CENTER_URL = "http://127.0.0.1:9";
	server = createServer((req, res) => {
		req.resume();
		res.writeHead(200, { "content-type": "text/event-stream" });
		res.end(`data: ${JSON.stringify({ id: "1", choices: [{ index: 0, delta: { content: "ok" }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);
	});
	await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
	host = await BambaoHost.create({
		dataDir: join(root, "data"),
		cwd,
		listener: { event: (_id, event) => void events.push(JSON.stringify(event)), uiRequest: () => {}, uiResolved: () => {}, sessionsChanged: () => {}, gatewaysChanged: () => {}, pluginsChanged: () => {}, pluginNotify: () => {} },
	});
}, 60_000);

afterAll(async () => {
	await host?.dispose();
	await new Promise<void>((r) => server.close(() => r()));
	if (previous.agentDir === undefined) delete process.env[AGENT_DIR_ENV];
	else process.env[AGENT_DIR_ENV] = previous.agentDir;
	if (previous.center === undefined) delete process.env.BAMBAO_CENTER_URL;
	else process.env.BAMBAO_CENTER_URL = previous.center;
	await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

describe("an open chat follows its gateway to a new address", () => {
	it("sends the next message to where the gateway is now", async () => {
		// Port 9 stands for last run's proxy port: nothing answers there.
		await host.call("gateway.save", { gateway: gateway("http://127.0.0.1:9/v1") });
		const { id } = await host.call("session.create", { cwd });
		await host.call("model.set", { sessionId: id, model: { provider: "moving", id: "m" } });

		await host.call("gateway.save", { gateway: gateway(`http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`) });
		await host.call("chat.prompt", { sessionId: id, text: "hi" });

		await vi.waitFor(() => expect(events.some((e) => e.includes('"type":"agent_end"') || e.includes('"type":"agent_settled"'))).toBe(true), { timeout: 20_000 });
		const reply = events.filter((e) => e.includes('"role":"assistant"')).at(-1);
		expect(reply).toContain('"text":"ok"');
	}, 30_000);
});
