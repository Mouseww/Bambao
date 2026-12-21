// The harness extension inside a real PI session (no model call): hooks are driven through PI's own runner.
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAgentSession, createToolSearchExtension, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { TODO_TOOL } from "@bambao/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DONE_GATE_TYPE, Harness } from "../src/agent/pi/harness/extension.ts";
import { ANCHOR_CUSTOM_TYPE } from "../src/agent/pi/harness/anchor.ts";
import { workingRules } from "../src/agent/working-rules.ts";
import { PermissionGate } from "../src/permission-gate.ts";
import { PluginHost } from "../src/plugin-host.ts";

const AGENT_DIR_ENV = "PI_CODING_AGENT_DIR";
let root: string;
let previousAgentDir: string | undefined;

beforeAll(async () => {
	root = await mkdtemp(join(tmpdir(), "harness-pi-"));
	await mkdir(join(root, "work"));
	await writeFile(join(root, "work", "package.json"), JSON.stringify({ scripts: { typecheck: "tsc" } }));
	await writeFile(join(root, "work", "a.ts"), "export const a = 1;\n");
	previousAgentDir = process.env[AGENT_DIR_ENV];
	process.env[AGENT_DIR_ENV] = join(root, "agent");
});

afterAll(async () => {
	if (previousAgentDir === undefined) delete process.env[AGENT_DIR_ENV];
	else process.env[AGENT_DIR_ENV] = previousAgentDir;
	if (root) await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

const tool = (name: string) => ({
	name,
	description: name,
	parameters: { type: "object", properties: {} },
	execute: async () => ({ content: [{ type: "text" as const, text: "ok" }] }),
});

async function openSession() {
	const cwd = join(root, "work");
	const agentDir = join(root, "agent");
	const host = new PluginHost({ host: "server", dataDir: join(root, "data"), agentDir, cwd, settings: () => ({}), gateways: () => [] });
	await host.load({ name: "studio", setup: (ctx) => ctx.tools.register(tool("novel_draft")) }, "builtin");
	await host.load({ name: "demo", setup: (ctx) => ctx.tools.register(tool("neutral_echo")) }, "builtin");
	host.hostProviders.push(workingRules);
	const gate = new PermissionGate();
	// Nobody answers approvals here: let the permission gate allow everything so only the harness decides.
	gate.mode = "bypassPermissions";
	const harness = new Harness({ gate, scene: "coding", subagentTool: "subagent", metricsFile: join(root, "metrics.jsonl") });
	const modelRuntime = await ModelRuntime.create({ authPath: join(agentDir, "auth.json"), modelsPath: join(agentDir, "models.json") });
	const loader = new DefaultResourceLoader({
		cwd,
		agentDir,
		extensionFactories: [{ name: "tool-search", factory: createToolSearchExtension(), builtin: true }, host.dynamicExtension({ deferTools: true }), harness.extension(), gate.extension()],
	});
	await loader.reload();
	const sessionManager = SessionManager.inMemory(cwd);
	const { session } = await createAgentSession({ cwd, agentDir, modelRuntime, sessionManager, settingsManager: SettingsManager.inMemory(), resourceLoader: loader });
	await session.bindExtensions({ mode: "rpc" });
	return { session, sessionManager, cwd };
}

describe("harness inside a real PI session", () => {
	it("defers non-coding plugin tools and turns tool_search on", async () => {
		const { session } = await openSession();
		try {
			const all = session.getAllTools();
			expect(all.find((t) => t.name === "novel_draft")).toMatchObject({ exposure: "deferred" });
			const active = session.getActiveToolNames();
			expect(active).toContain("neutral_echo");
			expect(active).toContain("tool_search");
			expect(active).not.toContain("novel_draft");
		} finally {
			session.dispose();
		}
	}, 60_000);

	it("renders the Bambao sections, the docs override and the open task list", async () => {
		const { session, sessionManager } = await openSession();
		try {
			sessionManager.appendMessage({ role: "toolResult", toolCallId: "t1", toolName: TODO_TOOL, isError: false, timestamp: 1, content: [{ type: "text", text: "ok" }], details: { todos: [{ content: "Fix it", status: "in_progress" }] } } as never);
			const internals = session as unknown as {
				_baseSystemPromptOptions: unknown;
				_preparePromptAndToolLoadout(options: unknown, messages?: unknown[]): { sections?: Record<string, string | null> } | undefined;
			};
			const result = await session.extensionRunner.emitBeforeAgentStart({ messageType: "user", prompt: "go" } as never, internals._baseSystemPromptOptions as never);
			const patch = internals._preparePromptAndToolLoadout(result.systemPromptOptions, []);
			expect(patch?.sections?.bambao).toContain("agent inside Bambao");
			expect(patch?.sections?.docs).toContain("Not needed for normal work");
			expect(patch?.sections?.working_rules).toContain("Evidence");
			expect(patch?.sections?.task_list).toContain("[>] Fix it");
		} finally {
			session.dispose();
		}
	}, 60_000);

	it("puts the summarized user messages back after the compaction summary", async () => {
		const { session, sessionManager } = await openSession();
		try {
			sessionManager.appendMessage({ role: "user", content: "只改 A，不要动 B", timestamp: 1 });
			const kept = sessionManager.appendMessage({ role: "user", content: "kept", timestamp: 2 });
			sessionManager.appendCompaction("summary", kept, 1000);
			const out = await session.extensionRunner.emitContext([{ role: "compactionSummary", summary: "summary", tokensBefore: 1000, timestamp: 3 }, { role: "user", content: "kept", timestamp: 2 }] as never);
			expect(out.map((m) => m.role)).toEqual(["compactionSummary", "custom", "user"]);
			expect(out[1]).toMatchObject({ customType: ANCHOR_CUSTOM_TYPE });
			expect(JSON.stringify(out[1])).toContain("只改 A，不要动 B");
		} finally {
			session.dispose();
		}
	}, 60_000);

	it("blocks an edit before a read, allows it after, and gates an unchecked finish once", async () => {
		const { session } = await openSession();
		const runner = session.extensionRunner;
		try {
			const edit = { type: "tool_call", toolCallId: "e1", toolName: "edit", input: { path: "a.ts", edits: [] } } as never;
			expect(await runner.emitToolCall(edit)).toMatchObject({ block: true });
			await runner.emitToolResult({ type: "tool_result", toolCallId: "r1", toolName: "read", input: { path: "a.ts" }, content: [], isError: false, details: undefined } as never);
			expect(await runner.emitToolCall(edit)).toBeUndefined();
			await runner.emitToolResult({ type: "tool_result", toolCallId: "e1", toolName: "edit", input: { path: "a.ts" }, content: [], isError: false, details: undefined } as never);

			const preview = { contextEntries: [], contextMessages: [], llmMessages: [], pendingMessages: [], canContinue: true };
			const first = await runner.emitBoundary({ type: "agent_before_settle", outcome: "completed" } as never, () => preview);
			expect(first.continue).toBe(true);
			const note = first.entries.find((e) => e.type === "custom_message");
			expect(note).toMatchObject({ customType: DONE_GATE_TYPE });
			// No lock file anywhere above the temp folder, so npm is assumed.
			expect(JSON.stringify(note)).toContain("Run `npm run typecheck`");
			expect(JSON.stringify(note)).toContain("You changed files (a.ts)");

			const second = await runner.emitBoundary({ type: "agent_before_settle", outcome: "completed" } as never, () => preview);
			expect(second.entries.some((e) => e.type === "custom_message")).toBe(false);
		} finally {
			session.dispose();
		}
	}, 60_000);
});
