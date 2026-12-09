// What the user does to a chat (steer, abort, rework) and how a turn ends (failure, settled) is reported to plugins by the
// host, so it must be the same whichever agent runtime drives the chat. Each runtime that is installed here runs the same scenarios.
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SessionSettledInfo, SessionSignal } from "@bambao/plugin-sdk";
import type { RuntimeKind, SessionEvent } from "@bambao/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BambaoHost } from "../src/host.ts";
import type { PluginHost } from "../src/plugin-host.ts";
import { FakeCompletionsLlm, FakeLlm, FakeResponsesLlm } from "./support/fake-llm.ts";

const AGENT_DIR_ENV = "PI_CODING_AGENT_DIR";

interface Fake {
	start(): Promise<void>;
	stop(): Promise<void>;
	enqueue(...turns: { blocks?: { type: "text"; text: string }[]; status?: number; delayMs?: number }[]): void;
	reset(): void;
	readonly baseUrl: string;
}

interface Case {
	kind: RuntimeKind;
	llm: Fake;
	gateway: { format: "anthropic-messages" | "openai-responses" | "openai-completions"; baseUrl: (b: string) => string; auth: "native" | "bearer" };
}

const CASES: Case[] = [
	{ kind: "claude-code", llm: new FakeLlm(), gateway: { format: "anthropic-messages", baseUrl: (b) => b, auth: "native" } },
	{ kind: "pi", llm: new FakeLlm(), gateway: { format: "anthropic-messages", baseUrl: (b) => b, auth: "native" } },
	{ kind: "codex", llm: new FakeResponsesLlm() as unknown as Fake, gateway: { format: "openai-responses", baseUrl: (b) => `${b}/v1`, auth: "bearer" } },
	{ kind: "opencode", llm: new FakeCompletionsLlm() as unknown as Fake, gateway: { format: "openai-completions", baseUrl: (b) => `${b}/v1`, auth: "bearer" } },
];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe.each(CASES)("signals on $kind", ({ kind, llm, gateway }) => {
	let root: string;
	let cwd: string;
	let host: BambaoHost;
	let previous: string | undefined;
	let available = false;
	let events: { sessionId: string; event: SessionEvent }[] = [];
	const signals: SessionSignal[] = [];
	const settledRuns: SessionSettledInfo[] = [];

	const settled = async (id: string, timeoutMs = 90_000): Promise<void> => {
		const start = Date.now();
		while (Date.now() - start < timeoutMs) {
			if (events.some((e) => e.sessionId === id && e.event.type === "agent_settled")) return;
			await sleep(50);
		}
		throw new Error("did not settle");
	};

	// Named, so the first message does not start an automatic title request that would take a queued fake reply.
	const newChat = async (): Promise<string> => {
		const snap = await host.call("session.create", { cwd, name: "signals", runtime: kind, gateway: { mode: "bambao", gatewayId: "fake", model: { provider: "fake", id: "fake-model" } } });
		await host.call("permission.set", { sessionId: snap.id, mode: "bypassPermissions" });
		return snap.id;
	};

	beforeAll(async () => {
		await llm.start();
		root = await mkdtemp(join(tmpdir(), `bambao-signals-${kind}-`));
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
		// Record what the host tells plugins, and still pass it on.
		const plugins = (host as unknown as { runtime: { plugins: PluginHost } }).runtime.plugins;
		const emitSignal = plugins.emitSignal.bind(plugins);
		const emitSettled = plugins.emitSettled.bind(plugins);
		plugins.emitSignal = (s) => {
			signals.push(s);
			emitSignal(s);
		};
		plugins.emitSettled = (s) => {
			settledRuns.push(s);
			emitSettled(s);
		};
		await host.call("gateway.save", {
			gateway: { id: "fake", name: "fake", format: gateway.format, baseUrl: gateway.baseUrl(llm.baseUrl), auth: { type: gateway.auth }, apiKey: "k", models: [{ id: "fake-model", name: "fake", contextWindow: 100_000 }] },
		});
		available = (await host.call("runtime.list", {})).find((r) => r.kind === kind)?.health.available === true;
	}, 90_000);

	afterAll(async () => {
		await host?.dispose();
		await llm.stop();
		if (previous === undefined) delete process.env[AGENT_DIR_ENV];
		else process.env[AGENT_DIR_ENV] = previous;
		if (root) await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
	});

	const reset = (): void => {
		events = [];
		signals.length = 0;
		settledRuns.length = 0;
		llm.reset();
	};

	describe("reported to plugins", { timeout: 180_000 }, () => {
		it("a normal turn is reported as settled and raises no signal", async (ctx) => {
			if (!available) ctx.skip();
			reset();
			const id = await newChat();
			llm.enqueue({ blocks: [{ type: "text", text: "all good" }] });
			await host.call("chat.prompt", { sessionId: id, text: "hello" });
			await settled(id);
			expect(settledRuns.filter((s) => s.sessionId === id)).toEqual([{ sessionId: id, runtime: kind, aborted: false }]);
			expect(signals.filter((s) => s.sessionId === id)).toEqual([]);
		});

		it("a message sent while the agent works is a steer, with the user's words", async (ctx) => {
			if (!available) ctx.skip();
			reset();
			const id = await newChat();
			llm.enqueue({ blocks: [{ type: "text", text: "working on it for a while" }], delayMs: 800 }, { blocks: [{ type: "text", text: "and the steer was seen" }] });
			await host.call("chat.prompt", { sessionId: id, text: "start long" });
			await sleep(300);
			await host.call("chat.prompt", { sessionId: id, text: "also include PINEAPPLE", delivery: "steer" });
			await settled(id);
			const steers = signals.filter((s) => s.sessionId === id && s.kind === "steer");
			expect(steers).toHaveLength(1);
			expect(steers[0]).toMatchObject({ runtime: kind, text: "also include PINEAPPLE" });
		});

		it("a steer sent to an idle chat is just a message, not a signal", async (ctx) => {
			if (!available) ctx.skip();
			reset();
			const id = await newChat();
			llm.enqueue({ blocks: [{ type: "text", text: "ok" }] });
			await host.call("chat.prompt", { sessionId: id, text: "hello", delivery: "steer" });
			await settled(id);
			expect(signals.filter((s) => s.sessionId === id)).toEqual([]);
		});

		it("stopping a run is an abort, and the run settles as aborted", async (ctx) => {
			if (!available) ctx.skip();
			reset();
			const id = await newChat();
			llm.enqueue({ blocks: [{ type: "text", text: "a long answer that keeps streaming slowly" }], delayMs: 1500 });
			await host.call("chat.prompt", { sessionId: id, text: "slow one" });
			await sleep(1000);
			await host.call("chat.abort", { sessionId: id });
			await settled(id);
			expect(signals.filter((s) => s.sessionId === id).map((s) => s.kind)).toEqual(["abort"]);
			expect(settledRuns.find((s) => s.sessionId === id)?.aborted).toBe(true);
		});

		it("stopping an idle chat is not a signal", async (ctx) => {
			if (!available) ctx.skip();
			reset();
			const id = await newChat();
			await host.call("chat.abort", { sessionId: id });
			expect(signals.filter((s) => s.sessionId === id)).toEqual([]);
		});

		it("a turn that ends in an error is a failure, carrying the error", async (ctx) => {
			if (!available) ctx.skip();
			reset();
			const id = await newChat();
			// Claude Code makes side requests of its own that would take a queued error; only the chat turn (it carries tools) is failed.
			if (kind === "claude-code" && llm instanceof FakeLlm) llm.failWhen = (req) => (Array.isArray(req.body.tools) && req.body.tools.length > 0 && req.lastUser.includes("break") ? 400 : undefined);
			else llm.enqueue({ status: 400 }); // PI retries a persistent error with backoff, so one queued error is enough
			await host.call("chat.prompt", { sessionId: id, text: "break" });
			await settled(id);
			const failures = signals.filter((s) => s.sessionId === id && s.kind === "failure");
			expect(failures.length).toBeGreaterThanOrEqual(1);
			expect(failures[0]?.runtime).toBe(kind);
			if (kind === "claude-code" && llm instanceof FakeLlm) llm.failWhen = undefined;
		});

		it("sending an earlier message again is a rework; editing it says so", async (ctx) => {
			if (!available) ctx.skip();
			const caps = (await host.call("runtime.list", {})).find((r) => r.kind === kind)?.capabilities;
			if (!caps?.rewind) ctx.skip();
			reset();
			const id = await newChat();
			llm.enqueue({ blocks: [{ type: "text", text: "first answer" }] }, { blocks: [{ type: "text", text: "second answer" }] }, { blocks: [{ type: "text", text: "third answer" }] });
			await host.call("chat.prompt", { sessionId: id, text: "first question" });
			await settled(id);
			let snap = await host.call("session.open", { sessionId: id });
			const first = snap.messages.findIndex((m) => m.role === "user");
			const ref = (i: number, s: typeof snap) => ({ index: i, role: s.messages[i]!.role, timestamp: s.messages[i]!.timestamp });
			events = [];
			await host.call("message.retry", { sessionId: id, ref: ref(first, snap) });
			await settled(id);
			snap = await host.call("session.open", { sessionId: id });
			events = [];
			await host.call("message.edit", { sessionId: id, ref: ref(snap.messages.findIndex((m) => m.role === "user"), snap), text: "first question reworded" });
			await settled(id);
			const reworks = signals.filter((s) => s.sessionId === id && s.kind === "rework");
			expect(reworks).toHaveLength(2);
			expect(reworks[0]).toMatchObject({ edited: false, text: "first question" });
			expect(reworks[1]).toMatchObject({ edited: true, text: "first question reworded" });
		});
	});
});
