import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AgentStore } from "../src/agents.ts";
import { SubagentRuntime } from "../src/runtime.ts";
import type { Runner } from "../src/types.ts";

type Result = { content: { text: string }[]; isError?: boolean };
type Exec = (id: string, params: Record<string, unknown>, signal?: AbortSignal) => Promise<Result>;

let dir: string;
beforeEach(async () => {
	dir = await mkdtemp(join(tmpdir(), "subagents-msg-"));
});
afterEach(async () => {
	await rm(dir, { recursive: true, force: true });
});

type AskParent = (question: string, from: string, signal: AbortSignal) => Promise<string>;

function setup(runner: Runner, answer?: (system: string, prompt: string, signal: AbortSignal) => Promise<string>, askParent?: AskParent) {
	const rt = new SubagentRuntime({
		store: new AgentStore(dir),
		cwd: () => dir,
		emit: () => {},
		maxParallel: 4,
		runners: { pi: runner, "claude-code": runner, codex: runner },
		...(answer ? { answer } : {}),
		...(askParent ? { askParent } : {}),
	});
	let exec!: Exec;
	(rt.extension() as unknown as { factory: (pi: never) => void }).factory({ registerTool: (t: { execute: Exec }) => (exec = t.execute), on: () => {}, sendMessage: () => {} } as never);
	return { rt, exec };
}

const gate = () => {
	let open!: () => void;
	const p = new Promise<void>((r) => (open = r));
	return { p, open };
};

/** Starts a background run and waits until the runner has reported what the test needs. */
async function start(exec: Exec, rt: SubagentRuntime): Promise<string> {
	await exec("c", { agent: "scout", task: "map the repo layout", background: true });
	await new Promise((r) => setTimeout(r, 20));
	return rt.list()[0]?.id as string;
}

describe("subagent progress", () => {
	it("status shows what a running agent is doing and its last steps", async () => {
		const g = gate();
		const { rt, exec } = setup(async (_job, hooks) => {
			hooks.model("gw/small");
			hooks.step({ kind: "tool", text: "", tool: "bash", args: "ls packages" });
			hooks.tool("bash");
			hooks.step({ kind: "text", text: "Found three packages so far." });
			hooks.tokens(1234);
			await g.p;
			return "done";
		});
		const id = await start(exec, rt);
		const text = (await exec("c2", { action: "status", id })).content[0]?.text ?? "";
		expect(text).toContain(`${id} scout: running (正在用 bash)`);
		expect(text).toContain("1 次工具调用");
		expect(text).toContain("1234 tokens");
		expect(text).toContain("任务: map the repo layout");
		expect(text).toContain("- 工具 bash ls packages（进行中）");
		expect(text).toContain("- 说: Found three packages so far.");
		g.open();
	});

	it("progress() lists every run, or says there are none", async () => {
		const { rt, exec } = setup(async () => "x");
		expect(rt.progress()).toContain("还没有委派");
		await exec("c", { agent: "scout", task: "t" });
		expect(rt.progress()).toContain("scout: completed");
		expect(rt.progress("nope")).toContain("没有找到");
	});
});

describe("telling a running subagent", () => {
	it("hands the message to a runner that has an inbox and records it as a step", async () => {
		const g = gate();
		const got: string[] = [];
		const { rt, exec } = setup(async (_job, hooks) => {
			hooks.inbox?.((text) => void got.push(text));
			await g.p;
			return "done";
		});
		const id = await start(exec, rt);
		const res = await exec("c2", { action: "send", id, message: "skip the tests folder" });
		expect(res.isError).toBeUndefined();
		expect(got).toEqual(["[Message from the main agent while you work]\nskip the tests folder"]);
		expect(rt.detail(id).steps.at(-1)).toMatchObject({ kind: "message", from: "main", text: "skip the tests folder" });
		await rt.tell(id, "and the docs", "user");
		expect(got[1]).toBe("[Message from the user while you work]\nand the docs");
		expect(rt.progress(id)).toContain("收到用户的消息: and the docs");
		g.open();
	});

	it("says so when the runner cannot take messages, when the run is over, or the text is unusable", async () => {
		const g = gate();
		const { rt, exec } = setup(async () => {
			await g.p;
			return "done";
		});
		const id = await start(exec, rt);
		await expect(rt.tell(id, "hello", "main")).rejects.toThrow("不支持中途收消息");
		await expect(rt.tell(id, "   ", "main")).rejects.toThrow("空的");
		await expect(rt.tell(id, "x".repeat(5000), "main")).rejects.toThrow("太长");
		await expect(rt.tell("nope", "hello", "main")).rejects.toThrow("没有找到");
		const refused = await exec("c2", { action: "send", id, message: "hello" });
		expect(refused.isError).toBe(true);
		g.open();
		await new Promise((r) => setTimeout(r, 20));
		await expect(rt.tell(id, "late", "main")).rejects.toThrow("只能给运行中的子代理发消息");
	});

	it("drops the inbox when the run ends, so a late message is refused rather than lost", async () => {
		let deliver: ((text: string) => void) | undefined;
		const { rt, exec } = setup(async (_job, hooks) => {
			hooks.inbox?.((text) => void text);
			deliver = () => {};
			return "done";
		});
		await exec("c", { agent: "scout", task: "t" });
		expect(deliver).toBeDefined();
		await expect(rt.tell(rt.list()[0]?.id as string, "late", "main")).rejects.toThrow("当前是 completed");
	});
});

describe("asking about a subagent", () => {
	it("answers from the task and the steps without touching the run", async () => {
		const g = gate();
		const seen: { system: string; prompt: string }[] = [];
		const { rt, exec } = setup(
			async (_job, hooks) => {
				hooks.step({ kind: "tool", text: "", tool: "grep", args: "TODO", result: "3 matches" });
				hooks.step({ kind: "text", text: "Three TODOs, all in src/api." });
				await g.p;
				return "done";
			},
			async (system, prompt) => {
				seen.push({ system, prompt });
				return "It is still grepping for TODOs.";
			},
		);
		const id = await start(exec, rt);
		const res = await exec("c2", { action: "ask", id, question: "What has it found?" });
		expect(res.content[0]?.text).toBe("It is still grepping for TODOs.");
		expect(seen[0]?.system).toContain("parallel copy");
		expect(seen[0]?.prompt).toContain("map the repo layout");
		expect(seen[0]?.prompt).toContain("[tool grep] TODO\n=> 3 matches");
		expect(seen[0]?.prompt).toContain("Three TODOs, all in src/api.");
		expect(seen[0]?.prompt.endsWith("What has it found?")).toBe(true);
		expect(rt.list()[0]?.state).toBe("running");
		g.open();
	});

	it("explains when no model is available or the question is empty", async () => {
		const g = gate();
		const { rt, exec } = setup(async () => {
			await g.p;
			return "done";
		});
		const id = await start(exec, rt);
		const none = await exec("c2", { action: "ask", id, question: "how far?" });
		expect(none.isError).toBe(true);
		expect(none.content[0]?.text).toContain("status");
		const empty = await setup(async () => "x", async () => "a").exec("c3", { action: "ask", id: "x", question: "" });
		expect(empty.isError).toBe(true);
		g.open();
	});

	it("passes a failing answer on as the tool's error", async () => {
		const g = gate();
		const { rt, exec } = setup(
			async () => {
				await g.p;
				return "done";
			},
			async () => {
				throw new Error("quota");
			},
		);
		const id = await start(exec, rt);
		const res = await exec("c2", { action: "ask", id, question: "how far?" });
		expect(res).toMatchObject({ isError: true });
		expect(res.content[0]?.text).toBe("quota");
		g.open();
	});
});

describe("answering in parallel, without interrupting", () => {
	it("a question to a busy run changes nothing about it: no step, no state change, it finishes as planned", async () => {
		const g = gate();
		let delivered = 0;
		const { rt, exec } = setup(
			async (_job, hooks) => {
				hooks.inbox?.(() => void delivered++);
				hooks.step({ kind: "text", text: "halfway" });
				await g.p;
				return "all done";
			},
			async () => "I am halfway.",
		);
		const id = await start(exec, rt);
		const stepsBefore = rt.detail(id).steps.length;
		const asked = await Promise.all([exec("a", { action: "ask", id, question: "how far?" }), exec("b", { action: "ask", id, question: "and now?" })]);
		expect(asked.map((r) => r.content[0]?.text)).toEqual(["I am halfway.", "I am halfway."]);
		expect(rt.list()[0]).toMatchObject({ state: "running", stoppable: true });
		expect(rt.detail(id).steps).toHaveLength(stepsBefore);
		expect(delivered).toBe(0);
		g.open();
		await new Promise((r) => setTimeout(r, 20));
		expect(rt.detail(id).output).toBe("all done");
		expect(rt.list()[0]?.state).toBe("completed");
	});

	it("a reply is written as the agent itself, not as a bystander", async () => {
		const g = gate();
		const seen: string[] = [];
		const { rt, exec } = setup(
			async () => {
				await g.p;
				return "x";
			},
			async (system) => {
				seen.push(system);
				return "ok";
			},
		);
		const id = await start(exec, rt);
		await rt.ask(id, "status?");
		expect(seen[0]).toContain("parallel copy");
		expect(seen[0]).toContain('Speak as yourself ("I")');
		g.open();
	});

	it("gives a child a way to ask its parent only when the host can answer, tied to the run's own stop signal", async () => {
		const g = gate();
		const asked: { question: string; from: string; signal: AbortSignal }[] = [];
		let ask: ((q: string) => Promise<string>) | undefined;
		const { rt, exec } = setup(
			async (_job, hooks) => {
				ask = hooks.askParent;
				await g.p;
				return "x";
			},
			undefined,
			async (question, from, signal) => {
				asked.push({ question, from, signal });
				return "plan B, as agreed";
			},
		);
		const id = await start(exec, rt);
		expect(await ask?.("which plan?")).toBe("plan B, as agreed");
		expect(asked[0]).toMatchObject({ question: "which plan?", from: "subagent scout" });
		expect(asked[0]?.signal.aborted).toBe(false);
		rt.stop(id);
		expect(asked[0]?.signal.aborted).toBe(true);
		g.open();

		let without: unknown = "unset";
		const bare = setup(async (_job, hooks) => {
			without = hooks.askParent;
			return "x";
		});
		await bare.exec("c", { agent: "scout", task: "t" });
		expect(without).toBeUndefined();
	});
});
