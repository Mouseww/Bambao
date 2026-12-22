// A chat moved or copied into another workspace must open there with its conversation and keep working, on each runtime.
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RuntimeKind, SessionEvent, SessionSnapshot } from "@bambao/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BambaoHost } from "../src/host.ts";
import { FakeCompletionsLlm, FakeLlm, FakeResponsesLlm } from "./support/fake-llm.ts";

const ENV = ["PI_CODING_AGENT_DIR", "CLAUDE_CONFIG_DIR"] as const;

interface Case {
	kind: RuntimeKind;
	llm: FakeLlm;
	format: "anthropic-messages" | "openai-responses" | "openai-completions";
	suffix: string;
	auth: "native" | "bearer";
}

const CASES: Case[] = [
	{ kind: "pi", llm: new FakeLlm(), format: "anthropic-messages", suffix: "", auth: "native" },
	{ kind: "claude-code", llm: new FakeLlm(), format: "anthropic-messages", suffix: "", auth: "native" },
	{ kind: "codex", llm: new FakeResponsesLlm() as unknown as FakeLlm, format: "openai-responses", suffix: "/v1", auth: "bearer" },
	{ kind: "opencode", llm: new FakeCompletionsLlm() as unknown as FakeLlm, format: "openai-completions", suffix: "/v1", auth: "bearer" },
];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe.each(CASES)("moving and copying a $kind chat", ({ kind, llm, format, suffix, auth }) => {
	let root: string;
	let dirs: string[];
	let host: BambaoHost;
	let available = false;
	let events: { sessionId: string; event: SessionEvent }[] = [];
	const previous = new Map<string, string | undefined>();

	const ask = async (id: string, text: string, reply: string): Promise<void> => {
		events = [];
		llm.enqueue({ blocks: [{ type: "text", text: reply }] });
		await host.call("chat.prompt", { sessionId: id, text });
		const start = Date.now();
		while (!events.some((e) => e.sessionId === id && e.event.type === "agent_settled")) {
			if (Date.now() - start > 90_000) throw new Error("did not settle");
			await sleep(50);
		}
	};
	const said = (snap: SessionSnapshot): string => JSON.stringify(snap.messages);
	const listed = async (id: string) => (await host.call("session.list", {})).find((s) => s.id === id);
	const workspaceOf = async (dir: string) => (await host.call("workspace.list", {})).find((w) => w.path.toLowerCase() === dir.toLowerCase())!.id;

	beforeAll(async () => {
		await llm.start();
		root = await mkdtemp(join(tmpdir(), `bambao-transfer-${kind}-`));
		dirs = ["one", "two", "three"].map((n) => join(root, n));
		for (const dir of dirs) await mkdir(dir);
		for (const name of ENV) previous.set(name, process.env[name]);
		process.env.PI_CODING_AGENT_DIR = join(root, "agent");
		process.env.CLAUDE_CONFIG_DIR = join(root, "claude");
		host = await BambaoHost.create({
			dataDir: join(root, "data"),
			cwd: dirs[0]!,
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
		for (const path of dirs) await host.call("workspace.add", { path });
		await host.call("gateway.save", {
			gateway: { id: "fake", name: "fake", format, baseUrl: `${llm.baseUrl}${suffix}`, auth: { type: auth }, apiKey: "k", models: [{ id: "fake-model", name: "fake", contextWindow: 100_000 }] },
		});
		available = (await host.call("runtime.list", {})).find((r) => r.kind === kind)?.health.available === true;
	}, 90_000);

	afterAll(async () => {
		await host?.dispose();
		await llm.stop();
		for (const [name, value] of previous) {
			if (value === undefined) delete process.env[name];
			else process.env[name] = value;
		}
		if (root) await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
	});

	it("carries the conversation into the other workspace and goes on there", { timeout: 240_000 }, async (ctx) => {
		if (!available) ctx.skip();
		const [one, two, three] = dirs as [string, string, string];
		const created = await host.call("session.create", { cwd: one, name: "carried", runtime: kind, gateway: { mode: "bambao", gatewayId: "fake", model: { provider: "fake", id: "fake-model" } } });
		await host.call("permission.set", { sessionId: created.id, mode: "bypassPermissions" });
		await ask(created.id, "remember PINEAPPLE", "noted MANGO");

		const moved = (await host.call("session.transfer", { sessionId: created.id, cwd: two, mode: "move" })).sessionId;
		expect((await listed(moved))?.workspaceId).toBe(await workspaceOf(two));
		if (moved !== created.id) expect(await listed(created.id)).toBeUndefined();
		const opened = await host.call("session.open", { sessionId: moved });
		expect(opened.cwd.toLowerCase()).toBe(two.toLowerCase());
		expect(said(opened)).toContain("PINEAPPLE");
		llm.reset();
		await ask(moved, "and KIWI", "noted again");
		// The model is told what was said before the move.
		expect(JSON.stringify(llm.requests)).toContain("PINEAPPLE");

		const copy = (await host.call("session.transfer", { sessionId: moved, cwd: three, mode: "copy" })).sessionId;
		expect(copy).not.toBe(moved);
		expect((await listed(copy))?.workspaceId).toBe(await workspaceOf(three));
		expect((await listed(moved))?.workspaceId).toBe(await workspaceOf(two));
		const second = await host.call("session.open", { sessionId: copy });
		expect(second.cwd.toLowerCase()).toBe(three.toLowerCase());
		expect(said(second)).toContain("KIWI");
		llm.reset();
		await ask(copy, "one more", "done");
		expect(JSON.stringify(llm.requests)).toContain("PINEAPPLE");
		// What is said in the copy stays out of the original.
		expect(said(await host.call("session.open", { sessionId: moved }))).not.toContain("one more");
	});

	it("refuses a folder that is not a workspace", { timeout: 120_000 }, async (ctx) => {
		if (!available) ctx.skip();
		const created = await host.call("session.create", { cwd: dirs[0]!, name: "stays", runtime: kind, gateway: { mode: "bambao", gatewayId: "fake", model: { provider: "fake", id: "fake-model" } } });
		await expect(host.call("session.transfer", { sessionId: created.id, cwd: join(root, "elsewhere"), mode: "move" })).rejects.toThrow(/workspaceNotFound/);
	});
});
