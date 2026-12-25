// A chat continued from another agent holds messages Claude Code's transcript does not: retry and edit must work on them.
// Runs the real Agent SDK against the scripted fake model, like host-cc-rewind.test.ts.
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChatMessage, SessionEvent, SessionSnapshot } from "@bambao/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BambaoHost } from "../src/host.ts";
import { FakeLlm } from "./support/fake-llm.ts";

const AGENT_DIR_ENV = "PI_CODING_AGENT_DIR";
const llm = new FakeLlm();
let root: string;
let cwd: string;
let host: BambaoHost;
let previous: string | undefined;
let events: { sessionId: string; event: SessionEvent }[] = [];

const gateway = { mode: "bambao" as const, gatewayId: "fake", model: { provider: "fake", id: "fake-model" } };
const answers = new Map<string, string[]>();
const willSay = (asked: string, reply: string): void => void answers.set(asked, [...(answers.get(asked) ?? []), reply]);
const isChatTurn = (req: { body: { tools?: unknown[] } }): boolean => Array.isArray(req.body.tools) && req.body.tools.length > 0;
llm.responder = (req) => {
	if (!isChatTurn(req)) return undefined;
	// The handoff quotes earlier messages, so match the newest wording first.
	for (const [asked, replies] of [...answers].reverse()) {
		if (replies.length && req.lastUser.includes(asked)) return [{ type: "text", text: replies.shift()! }];
	}
	return undefined;
};

async function settled(id: string, timeoutMs = 60_000): Promise<void> {
	const start = Date.now();
	while (Date.now() - start < timeoutMs) {
		if (events.some((e) => e.sessionId === id && e.event.type === "agent_settled")) return;
		await new Promise((r) => setTimeout(r, 50));
	}
	throw new Error("did not settle");
}

const textOf = (m: ChatMessage): string => {
	const c = (m as { content: unknown }).content;
	if (typeof c === "string") return c;
	return Array.isArray(c) ? c.map((p: { text?: string }) => p.text ?? "").join("") : "";
};
const shown = (s: SessionSnapshot): string[] => s.messages.filter((m) => m.role === "user" || m.role === "assistant").map((m) => `${m.role}:${textOf(m)}`);
const refAt = (s: SessionSnapshot, index: number) => ({ index, role: s.messages[index]!.role, timestamp: s.messages[index]!.timestamp });
const lastSent = (): string => JSON.stringify(llm.requests.filter(isChatTurn).at(-1)!.body.messages);
const indexOf = (s: SessionSnapshot, asked: string): number => s.messages.findIndex((m) => m.role === "user" && textOf(m) === asked);
const open = (id: string) => host.call("session.open", { sessionId: id });

async function say(id: string, text: string): Promise<void> {
	events = [];
	await host.call("chat.prompt", { sessionId: id, text });
	await settled(id);
}

/** Two exchanges in PI, then the chat moves to Claude Code. */
async function switched(tag: string): Promise<SessionSnapshot> {
	willSay(`${tag} one`, `${tag}-answer-one`);
	willSay(`${tag} two`, `${tag}-answer-two`);
	const created = await host.call("session.create", { cwd });
	await host.call("model.set", { sessionId: created.id, model: gateway.model });
	await say(created.id, `${tag} one`);
	await say(created.id, `${tag} two`);
	return host.call("session.switchRuntime", { sessionId: created.id, runtime: "claude-code", gateway });
}

async function retry(id: string, snap: SessionSnapshot, index: number): Promise<SessionSnapshot> {
	events = [];
	await host.call("message.retry", { sessionId: id, ref: refAt(snap, index) });
	await settled(id);
	return open(id);
}

beforeAll(async () => {
	await llm.start();
	root = await mkdtemp(join(tmpdir(), "bambao-hostcc-switch-"));
	cwd = join(root, "work");
	await mkdir(cwd);
	previous = process.env[AGENT_DIR_ENV];
	process.env[AGENT_DIR_ENV] = join(root, "agent");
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
	await host.call("gateway.save", {
		gateway: { id: "fake", name: "fake", format: "anthropic-messages", baseUrl: llm.baseUrl, auth: { type: "native" }, apiKey: "k", models: [{ id: "fake-model", name: "fake" }] },
	});
}, 90_000);

afterAll(async () => {
	await host?.dispose();
	await llm.stop();
	if (previous === undefined) delete process.env[AGENT_DIR_ENV];
	else process.env[AGENT_DIR_ENV] = previous;
	if (root) await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

describe("Claude Code: retry and fork after switching agent", { timeout: 180_000 }, () => {
	it("retries a message from before the switch, keeping what came before it", async () => {
		const snap = await switched("alpha");
		willSay("alpha two", "alpha-answer-NEW");
		const after = await retry(snap.id, snap, indexOf(snap, "alpha two"));
		expect(shown(after)).toEqual(["user:alpha one", "assistant:alpha-answer-one", "user:alpha two", "assistant:alpha-answer-NEW"]);
		expect(lastSent()).toContain("alpha-answer-one");
		expect(lastSent()).not.toContain("alpha-answer-two");
		await host.call("session.close", { sessionId: snap.id });
		expect(shown(await open(snap.id))).toEqual(shown(after));
		await host.call("session.delete", { sessionId: snap.id });
	});

	it("retries the first message sent after the switch without losing the earlier chat", async () => {
		const snap = await switched("beta");
		willSay("beta three", "beta-answer-three");
		await say(snap.id, "beta three");
		const before = await open(snap.id);
		willSay("beta three", "beta-answer-NEW");
		const after = await retry(snap.id, before, indexOf(before, "beta three"));
		expect(shown(after)).toEqual(["user:beta one", "assistant:beta-answer-one", "user:beta two", "assistant:beta-answer-two", "user:beta three", "assistant:beta-answer-NEW"]);
		expect(lastSent()).toContain("beta-answer-two");
		await host.call("session.delete", { sessionId: snap.id });
	});

	const fork = (snap: SessionSnapshot, index: number) => host.call("message.fork", { sessionId: snap.id, ref: refAt(snap, index) });

	it("forks at a question from before the switch, handing the earlier chat to the model", async () => {
		const snap = await switched("gamma");
		const forked = await fork(snap, indexOf(snap, "gamma two"));
		expect(forked.editorText).toBe("gamma two");
		expect(shown(forked.snapshot)).toEqual(["user:gamma one", "assistant:gamma-answer-one"]);
		willSay("gamma three", "gamma-answer-three");
		await say(forked.snapshot.id, "gamma three");
		expect(lastSent()).toContain("gamma-answer-one");
		expect(lastSent()).not.toContain("gamma-answer-two");
		await host.call("session.close", { sessionId: forked.snapshot.id });
		expect(shown(await open(forked.snapshot.id))).toEqual(["user:gamma one", "assistant:gamma-answer-one", "user:gamma three", "assistant:gamma-answer-three"]);
		await host.call("session.delete", { sessionId: forked.snapshot.id });
		await host.call("session.delete", { sessionId: snap.id });
	});

	it("forks at a reply from before the switch, keeping that exchange", async () => {
		const snap = await switched("delta");
		const forked = await fork(snap, indexOf(snap, "delta one") + 1);
		expect(forked.editorText).toBeUndefined();
		expect(shown(forked.snapshot)).toEqual(["user:delta one", "assistant:delta-answer-one"]);
		await host.call("session.delete", { sessionId: forked.snapshot.id });
		await host.call("session.delete", { sessionId: snap.id });
	});

	it("forks at the first question after the switch without losing the earlier chat", async () => {
		const snap = await switched("epsilon");
		willSay("epsilon three", "epsilon-answer-three");
		await say(snap.id, "epsilon three");
		const before = await open(snap.id);
		const forked = await fork(before, indexOf(before, "epsilon three"));
		expect(shown(forked.snapshot)).toEqual(["user:epsilon one", "assistant:epsilon-answer-one", "user:epsilon two", "assistant:epsilon-answer-two"]);
		willSay("epsilon four", "epsilon-answer-four");
		await say(forked.snapshot.id, "epsilon four");
		expect(lastSent()).toContain("epsilon-answer-two");
		expect(lastSent()).not.toContain("epsilon three");
		await host.call("session.delete", { sessionId: forked.snapshot.id });
		await host.call("session.delete", { sessionId: snap.id });
	});
});
