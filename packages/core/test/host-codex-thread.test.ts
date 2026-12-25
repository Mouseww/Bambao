// A Codex thread that had no turn yet is not on disk: restarting Codex on it must not break the chat.
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { SessionEvent } from "@bambao/protocol";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { BambaoHost } from "../src/host.ts";

const AGENT_DIR_ENV = "PI_CODING_AGENT_DIR";
const FAKE_CODEX = fileURLToPath(new URL("./support/fake-codex-app-server.mjs", import.meta.url));
let root: string;
let cwd: string;
let host: BambaoHost;
let previous: string | undefined;
let events: { sessionId: string; event: SessionEvent }[] = [];

beforeAll(async () => {
	root = await mkdtemp(join(tmpdir(), "bambao-codexthread-"));
	cwd = join(root, "work");
	await mkdir(cwd);
	previous = process.env[AGENT_DIR_ENV];
	process.env[AGENT_DIR_ENV] = join(root, "agent");
	host = await BambaoHost.create({
		dataDir: join(root, "data"),
		cwd,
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
	await host.call("gateway.save", {
		gateway: { id: "fake", name: "fake", format: "openai-responses", baseUrl: "http://127.0.0.1:1/v1", auth: { type: "bearer" }, apiKey: "k", models: [{ id: "fake-model", name: "fake" }] },
	});
	await host.call("agent.save", { agent: { id: "fake-codex", name: "Fake Codex", kind: "codex", executable: FAKE_CODEX } });
}, 90_000);

afterAll(async () => {
	await host?.dispose();
	if (previous === undefined) delete process.env[AGENT_DIR_ENV];
	else process.env[AGENT_DIR_ENV] = previous;
	if (root) await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

async function ask(sessionId: string, text: string): Promise<void> {
	events = [];
	await host.call("chat.prompt", { sessionId, text });
	await vi.waitFor(() => expect(events.some((e) => e.sessionId === sessionId && e.event.type === "agent_settled")).toBe(true), { timeout: 30_000 });
}

const createChat = () =>
	host.call("session.create", { cwd, runtime: "codex", agent: "fake-codex", gateway: { mode: "bambao", gatewayId: "fake", model: { provider: "fake", id: "fake-model" } } });

const history = async (sessionId: string) => JSON.stringify((await host.call("session.open", { sessionId })).messages);

describe("Codex thread restarted before its first turn", { timeout: 120_000 }, () => {
	it("starts a thread instead, and keeps to it afterwards", async () => {
		const snap = await createChat();
		await host.call("session.close", { sessionId: snap.id });
		await host.call("session.open", { sessionId: snap.id });
		await ask(snap.id, "remember the number 42");
		expect(await history(snap.id)).toContain("echo: ");

		// The new thread is the one recorded: reopening resumes it, so nothing is replayed to it as a handoff.
		await host.call("session.close", { sessionId: snap.id });
		await host.call("session.open", { sessionId: snap.id });
		await ask(snap.id, "what was it");
		const messages = (await host.call("session.open", { sessionId: snap.id })).messages;
		const last = JSON.stringify(messages.at(-1));
		expect(last).toContain("what was it");
		expect(last).not.toContain("remember the number 42");
	});

	it("keeps the conversation of a chat switched to Codex and reopened before the next message", async () => {
		const first = await createChat();
		await ask(first.id, "the codeword is pelican");
		const switched = await host.call("session.switchRuntime", { sessionId: first.id, runtime: "codex", agent: "fake-codex", gateway: { mode: "bambao", gatewayId: "fake", model: { provider: "fake", id: "fake-model" } } });
		await host.call("session.close", { sessionId: switched.id });
		await host.call("session.open", { sessionId: switched.id });
		await ask(switched.id, "which codeword");
		const last = JSON.stringify((await host.call("session.open", { sessionId: switched.id })).messages.at(-1));
		expect(last).toContain("the codeword is pelican");
	});
});
