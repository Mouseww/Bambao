// 问一下 in charge of a goal, run through the real host: the main agent is a real runtime and both agents talk to a scripted
// model server. Each runtime installed here runs the same scenarios; the others are skipped.
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AskWatch, CHOICE_PLUGIN, CHOICE_TOOL, CHOICE_TOPIC, type ChoicePending, type RuntimeKind } from "@bambao/protocol";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import choice from "../../../plugins/choice/src/index.ts";
import { BambaoHost } from "../src/host.ts";
import { FakeCompletionsLlm, FakeLlm, FakeResponsesLlm } from "./support/fake-llm.ts";

const AGENT_DIR_ENV = "PI_CODING_AGENT_DIR";
/** More than any scenario uses: every request is answered by the router, in whatever order they come. */
const TURNS = 40;

type Reply = { text: string } | { tool: string; input: unknown };
interface Request {
	body: { tools?: unknown };
}
interface Fake {
	start(): Promise<void>;
	stop(): Promise<void>;
	enqueue(...turns: { blocks: (req: Request) => unknown[] }[]): void;
	reset(): void;
	readonly baseUrl: string;
	readonly requests: readonly Request[];
}

interface Case {
	kind: RuntimeKind;
	llm: Fake;
	gateway: { format: "anthropic-messages" | "openai-responses" | "openai-completions"; path: string; auth: "native" | "bearer" };
	/** A tool call in the format of this server; `offered` lists the tool names in the request. */
	call(tool: string, input: unknown, offered: string[]): unknown;
}

const named = (tool: string, offered: string[]): string => offered.find((n) => n === tool || n.endsWith(`_${tool}`)) ?? tool;

const CASES: Case[] = [
	{ kind: "pi", llm: new FakeLlm() as unknown as Fake, gateway: { format: "anthropic-messages", path: "", auth: "native" }, call: (tool, input, offered) => ({ type: "tool_use", name: named(tool, offered), input }) },
	{ kind: "claude-code", llm: new FakeLlm() as unknown as Fake, gateway: { format: "anthropic-messages", path: "", auth: "native" }, call: (tool, input, offered) => ({ type: "tool_use", name: named(tool, offered), input }) },
	{ kind: "codex", llm: new FakeResponsesLlm() as unknown as Fake, gateway: { format: "openai-responses", path: "/v1", auth: "bearer" }, call: (tool, input) => ({ type: "mcp", tool, input }) },
	{ kind: "opencode", llm: new FakeCompletionsLlm() as unknown as Fake, gateway: { format: "openai-completions", path: "/v1", auth: "bearer" }, call: (tool, input, offered) => ({ type: "tool", name: named(tool, offered), input }) },
];

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const toolNames = (body: Request["body"]): string[] =>
	(Array.isArray(body.tools) ? body.tools : []).map((t: { name?: string; function?: { name?: string } }) => t.name ?? t.function?.name ?? "");

const QUESTION = { questions: [{ question: "Which format?", header: "Format", options: [{ label: "CSV" }, { label: "JSON" }] }] };

describe.each(CASES)("supervision on $kind", ({ kind, llm, gateway, call }) => {
	let root: string;
	let cwd: string;
	let host: BambaoHost;
	let previous: string | undefined;
	let available = false;
	let pending: ChoicePending[] = [];
	/** What the side agent and the main agent say, from everything in the request. */
	let side: (seen: string) => Reply;
	let main: (seen: string) => Reply;

	const route = (req: Request): unknown[] => {
		const seen = JSON.stringify(req.body);
		const reply = seen.includes("You are in charge of an AI agent") ? side(seen) : main(seen);
		return ["text" in reply ? { type: "text", text: reply.text } : call(reply.tool, reply.input, toolNames(req.body))];
	};

	const newChat = async (): Promise<string> => {
		const snap = await host.call("session.create", { cwd, name: "supervised", runtime: kind, gateway: { mode: "bambao", gatewayId: "fake", model: { provider: "fake", id: "fake-model" } } });
		await host.call("permission.set", { sessionId: snap.id, mode: "bypassPermissions" });
		return snap.id;
	};

	const watchUntil = async (id: string, done: (watch: AskWatch) => boolean, timeoutMs = 60_000): Promise<AskWatch> => {
		const start = Date.now();
		let last: AskWatch | undefined;
		while (Date.now() - start < timeoutMs) {
			last = (await host.call("ask.get", { sessionId: id })).watch;
			if (last && done(last)) return last;
			await sleep(50);
		}
		throw new Error(`goal did not get there: ${JSON.stringify(last)}`);
	};

	const panelOpen = async (id: string): Promise<void> => {
		const start = Date.now();
		while (Date.now() - start < 60_000) {
			if (pending.some((p) => p.sessionId === id)) return;
			await sleep(50);
		}
		throw new Error("no question was asked");
	};

	beforeAll(async () => {
		await llm.start();
		root = await mkdtemp(join(tmpdir(), `bambao-watch-${kind}-`));
		cwd = join(root, "work");
		await mkdir(cwd);
		previous = process.env[AGENT_DIR_ENV];
		process.env[AGENT_DIR_ENV] = join(root, "agent");
		host = await BambaoHost.create({
			dataDir: join(root, "data"),
			cwd,
			builtinPlugins: [choice],
			listener: {
				event: () => {},
				uiRequest: () => {},
				uiResolved: () => {},
				sessionsChanged: () => {},
				gatewaysChanged: () => {},
				pluginsChanged: () => {},
				pluginNotify: () => {},
				pluginEvent: (name, topic, data) => {
					if (name === CHOICE_PLUGIN && topic === CHOICE_TOPIC) pending = data as ChoicePending[];
				},
			},
		});
		await host.call("gateway.save", {
			gateway: { id: "fake", name: "fake", format: gateway.format, baseUrl: `${llm.baseUrl}${gateway.path}`, auth: { type: gateway.auth }, apiKey: "k", models: [{ id: "fake-model", name: "fake", contextWindow: 100_000 }] },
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

	beforeEach(() => {
		llm.reset();
		llm.enqueue(...Array.from({ length: TURNS }, () => ({ blocks: route })));
	});

	describe("drives the main agent", { timeout: 180_000 }, () => {
		it("sends work, corrects an unproven claim and finishes", async (ctx) => {
			if (!available) ctx.skip();
			main = (seen) => ({ text: seen.includes("STEP-TWO") ? "ran them: 12/12 passed" : "it works, I skipped the tests" });
			side = (seen) => {
				if (seen.includes("12/12 passed")) return { tool: "finish", input: { status: "complete", summary: "tests pass" } };
				if (seen.includes("I skipped the tests")) return { tool: "instruct_main", input: { text: "STEP-TWO run the tests and show the output" } };
				return { tool: "instruct_main", input: { text: "STEP-ONE build it" } };
			};
			const id = await newChat();
			await host.call("ask.watch", { sessionId: id, goal: "build it, tests must pass" });
			const watch = await watchUntil(id, (w) => w.status !== "active");
			expect(watch).toMatchObject({ status: "complete", rounds: 2, note: "tests pass" });
			expect(watch.log.map((e) => e.kind)).toEqual(["instruct", "instruct", "complete"]);
			const said = JSON.stringify((await host.call("session.open", { sessionId: id })).messages);
			expect(said).toContain("STEP-ONE");
			expect(said).toContain("12/12 passed");
		});

		it("answers a question the main agent asks on the way", async (ctx) => {
			if (!available) ctx.skip();
			main = (seen) => (seen.includes("Which format?") ? { text: "exported" } : { tool: CHOICE_TOOL, input: QUESTION });
			side = (seen) => {
				if (seen.includes("waiting for an answer")) return { tool: "answer_question", input: { answers: ["JSON"] } };
				if (seen.includes("exported")) return { tool: "finish", input: { status: "complete", summary: "exported" } };
				return { tool: "instruct_main", input: { text: "write the file" } };
			};
			const id = await newChat();
			await host.call("ask.watch", { sessionId: id, goal: "save it as JSON" });
			const watch = await watchUntil(id, (w) => w.status !== "active");
			expect(watch.log.map((e) => e.kind)).toEqual(["instruct", "answer", "complete"]);
			expect(watch.log[1]?.text).toContain("JSON");
			expect(pending).toEqual([]);
		});

		it("answers a question that was already open when it took over", async (ctx) => {
			if (!available) ctx.skip();
			main = (seen) => (seen.includes("Which format?") ? { text: "exported" } : { tool: CHOICE_TOOL, input: QUESTION });
			side = (seen) => (seen.includes("waiting for an answer") ? { tool: "answer_question", input: { answers: ["JSON"] } } : { tool: "finish", input: { status: "complete", summary: "exported" } });
			const id = await newChat();
			await host.call("chat.prompt", { sessionId: id, text: "write the file" });
			await panelOpen(id);
			await host.call("ask.watch", { sessionId: id, goal: "save it as JSON" });
			const watch = await watchUntil(id, (w) => w.status !== "active", 20_000);
			expect(watch.log.map((e) => e.kind)).toEqual(["answer", "complete"]);
		});

		it("pauses when the user stops the main agent", async (ctx) => {
			if (!available) ctx.skip();
			main = () => ({ tool: CHOICE_TOOL, input: QUESTION });
			side = (seen) => (seen.includes("waiting for an answer") ? { tool: "leave_to_user", input: { reason: "yours to pick" } } : { tool: "instruct_main", input: { text: "write the file" } });
			const id = await newChat();
			await host.call("ask.watch", { sessionId: id, goal: "save it" });
			await watchUntil(id, (w) => w.log.some((e) => e.kind === "note"));
			await host.call("chat.abort", { sessionId: id });
			const watch = await watchUntil(id, (w) => w.status !== "active");
			expect(watch.status).toBe("paused");
			expect(watch.log.map((e) => e.kind)).toEqual(["instruct", "note"]);
		});
	});
});
