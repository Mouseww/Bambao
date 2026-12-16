// ACP launch policy (docs/runtime-parity-impl-plan.md 2.D): the mode as `systemPrompt` when the agent advertises it,
// else as hidden context; restart through `session/load` or a new session with the transcript handed over.
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ModePolicy } from "@bambao/plugin-sdk";
import type { SessionEvent } from "@bambao/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { overThreshold, summaryPrompt } from "../src/agent/acp/acp-compaction.ts";
import { classifyPolicyKeys, modeContextBlock, needsRestart, systemPromptParam, systemPromptSupport } from "../src/agent/acp/acp-policy.ts";
import { AcpRuntime } from "../src/agent/acp/acp-runtime.ts";
import { ToolBus } from "../src/agent/bus/tool-bus.ts";
import { type LaunchPolicy, NO_VEIL } from "../src/agent/launch-policy.ts";
import { GatewayRelay } from "../src/agent/relay/gateway-relay.ts";
import type { RuntimeServices, RuntimeSession } from "../src/agent/types.ts";
import { PermissionGate } from "../src/permission-gate.ts";
import { UIBridge } from "../src/ui-bridge.ts";

const AGENT = fileURLToPath(new URL("./support/fake-acp-agent.mjs", import.meta.url));

const mode = (compose: ModePolicy["compose"], prompt: string): ModePolicy => ({ id: `m-${prompt}`, title: "Reviewer", compose, prompt, tools: [] });
const policyWith = (m: ModePolicy | null): LaunchPolicy => ({ autoCompaction: false, compactPercent: 80, mode: m, veil: NO_VEIL, skillDirs: [], mcpServers: [] });

describe("ACP policy helpers", () => {
	it("reads the systemPrompt capability and its override sub-capability", () => {
		expect(systemPromptSupport({})).toBe("none");
		expect(systemPromptSupport({ sessionCapabilities: {} })).toBe("none");
		expect(systemPromptSupport({ sessionCapabilities: { systemPrompt: {} } })).toBe("append");
		expect(systemPromptSupport({ sessionCapabilities: { systemPrompt: { mode: { override: {} } } } })).toBe("override");
	});

	it("builds the systemPrompt field; replace falls back to append without override", () => {
		expect(systemPromptParam(mode("replace", "X"), "override")).toEqual({ mode: "override", content: [{ type: "text", text: "X" }] });
		expect(systemPromptParam(mode("strict", "X"), "append")?.mode).toBe("append");
		expect(systemPromptParam(mode("append", "X"), "override")?.mode).toBe("append");
		expect(systemPromptParam(mode("append", "X"), "none")).toBeUndefined();
		expect(systemPromptParam(mode("append", "  "), "append")).toBeUndefined();
		expect(systemPromptParam(null, "append")).toBeUndefined();
		expect(modeContextBlock(mode("append", "Be brief"))).toContain("Be brief");
		expect(modeContextBlock(null)).toBe("");
	});

	it("classifies changed keys and decides when to restart", () => {
		expect(classifyPolicyKeys(["autoCompaction", "compactPercent", "mode", "mcp", "veil", "skills"])).toEqual({ live: ["autoCompaction", "compactPercent"], nextTurn: ["mode", "mcp"], unsupported: ["veil", "skills"] });
		expect(needsRestart(["mode"], "none")).toBe(false);
		expect(needsRestart(["mode"], "append")).toBe(true);
		expect(needsRestart(["mcp"], "none")).toBe(true);
		expect(needsRestart(["compactPercent"], "override")).toBe(false);
	});

	it("compares usage with the threshold only when auto-compaction is on and the window is known", () => {
		expect(overThreshold({ autoCompaction: true, compactPercent: 80 }, 800, 1000)).toBe(true);
		expect(overThreshold({ autoCompaction: true, compactPercent: 80 }, 799, 1000)).toBe(false);
		expect(overThreshold({ autoCompaction: false, compactPercent: 10 }, 900, 1000)).toBe(false);
		expect(overThreshold({ autoCompaction: true, compactPercent: 10 }, 900, 0)).toBe(false);
		expect(summaryPrompt(" keep paths ")).toContain("Also: keep paths");
	});
});

let root: string;
let cwd: string;
let bus: ToolBus;
let relay: GatewayRelay;
let services: RuntimeServices;

interface Harness {
	session: RuntimeSession;
	events: SessionEvent[];
	setPolicy(p: LaunchPolicy): void;
}

async function open(env: Record<string, string>, initial: LaunchPolicy): Promise<Harness> {
	let current = initial;
	const rt = new AcpRuntime(async () => services, () => ({ id: "fake", name: "Fake Agent", command: AGENT, args: [], env: { ...process.env, ...env } }));
	const events: SessionEvent[] = [];
	const gate = new PermissionGate();
	gate.mode = "bypassPermissions";
	const session = await rt.create({ cwd, permission: gate, ui: new UIBridge({ request: () => {}, resolved: () => {} }), hooks: { event: (e) => void events.push(e) }, policy: async () => current });
	return { session, events, setPolicy: (p) => (current = p) };
}

async function ask(h: Harness, text: string): Promise<string> {
	await h.session.prompt({ text }, "send");
	await h.session.waitForIdle();
	return h.session.lastReply();
}

beforeAll(async () => {
	root = await mkdtemp(join(tmpdir(), "bambao-acp-policy-"));
	cwd = join(root, "work");
	await mkdir(cwd);
	bus = new ToolBus();
	await bus.start();
	relay = new GatewayRelay({});
	await relay.start();
	services = {
		bus,
		relay,
		plugins: {
			externalView: async () => ({ tools: [] }),
			collectContextExternal: async () => ({ static: { sections: {}, guidelines: [] }, turn: [] }),
		} as never,
		gateway: () => undefined,
		dataDir: root,
		log: { info: () => {}, warn: () => {} },
	};
});

afterAll(async () => {
	await bus?.stop();
	await relay?.stop();
	if (root) await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

describe("ACP launch policy with a scripted agent", { timeout: 60_000 }, () => {
	it("sends the mode as systemPrompt and reloads the session when it changes", async () => {
		const h = await open({ FAKE_ACP_SYSPROMPT: "override" }, policyWith(mode("replace", "FIRST-MODE")));
		expect(h.session.capabilities.systemPromptReplace).toBe("restart");
		let reply = await ask(h, "echo context");
		expect(reply).toContain('SYS:{"mode":"override","content":[{"type":"text","text":"FIRST-MODE"}]}');
		expect(reply).not.toContain("Active mode");
		const next = policyWith(mode("append", "SECOND-MODE"));
		h.setPolicy(next);
		expect(h.session.applyPolicy!(next, ["mode", "veil"])).toEqual({ live: [], nextTurn: ["mode"], unsupported: ["veil"] });
		const native = h.session.nativeId;
		reply = await ask(h, "echo context");
		// a new process reloaded the same session with the new prompt
		expect(reply).toContain("NEW:0 LOAD:1");
		expect(reply).toContain('SYS:{"mode":"append","content":[{"type":"text","text":"SECOND-MODE"}]}');
		expect(h.session.nativeId).toBe(native);
		await h.session.dispose();
	});

	it("without loadSession, a restart opens a new session and hands the transcript over", async () => {
		const h = await open({ FAKE_ACP_SYSPROMPT: "append", FAKE_ACP_LOAD: "0" }, policyWith(mode("replace", "FIRST-MODE")));
		expect(h.session.capabilities.systemPromptReplace).toBe("none");
		expect(await ask(h, "hello")).toBe("Hi there");
		const next = policyWith(mode("replace", "SECOND-MODE"));
		h.setPolicy(next);
		h.session.applyPolicy!(next, ["mode"]);
		const reply = await ask(h, "echo context");
		expect(reply).toContain("NEW:1 LOAD:0");
		expect(reply).toContain('SYS:{"mode":"append","content":[{"type":"text","text":"SECOND-MODE"}]}');
		expect(reply).toContain("previous_conversation");
		expect(reply).toContain("Hi there");
		await h.session.dispose();
	});

	it("without systemPrompt support, the mode goes as hidden context and a change needs no restart", async () => {
		const h = await open({}, policyWith(mode("append", "FIRST-MODE")));
		let reply = await ask(h, "echo context");
		expect(reply).toContain("SYS:null");
		expect(reply).toContain("FIRST-MODE");
		reply = await ask(h, "echo context");
		expect(reply).not.toContain("FIRST-MODE");
		const next = policyWith(mode("append", "SECOND-MODE"));
		expect(h.session.applyPolicy!(next, ["mode"]).nextTurn).toEqual(["mode"]);
		reply = await ask(h, "echo context");
		expect(reply).toContain("SECOND-MODE");
		expect(reply).toContain("NEW:1 LOAD:0");
		await h.session.dispose();
	});

	it("applies compaction settings at once and restarts for MCP changes", async () => {
		const h = await open({}, policyWith(null));
		expect(await ask(h, "hello")).toBe("Hi there");
		const next = { ...policyWith(null), autoCompaction: true, compactPercent: 50 };
		expect(h.session.applyPolicy!(next, ["autoCompaction", "compactPercent", "mcp", "skills"])).toEqual({ live: ["autoCompaction", "compactPercent"], nextTurn: ["mcp"], unsupported: ["skills"] });
		expect(await ask(h, "echo context")).toContain("NEW:0 LOAD:1");
		await h.session.dispose();
	});

	const pid = (reply: string) => /PID:(\d+)/.exec(reply)?.[1];
	const replies = (h: Harness) => h.session.messages().filter((m) => m.role === "assistant").map((m) => JSON.stringify(m));

	it("a prompt queued behind a running turn still gets the pending restart", async () => {
		const h = await open({}, policyWith(null));
		const before = pid(await ask(h, "echo context"));
		await h.session.prompt({ text: "slow" }, "send");
		expect(await h.session.prompt({ text: "echo context" }, "send")).toBe("queued");
		h.session.applyPolicy!(policyWith(null), ["mcp"]);
		await h.session.waitForIdle();
		const after = h.session.lastReply();
		expect(after).toContain("LOAD:1");
		expect(pid(after)).not.toBe(before);
		await h.session.dispose();
	});

	it("concurrent prompts share the restart; a policy applied during it is not lost", async () => {
		const h = await open({ FAKE_ACP_SYSPROMPT: "append" }, policyWith(mode("append", "FIRST-MODE")));
		const first = pid(await ask(h, "echo context"));
		const second = policyWith(mode("append", "SECOND-MODE"));
		h.setPolicy(second);
		h.session.applyPolicy!(second, ["mode"]);
		const a = h.session.prompt({ text: "echo context" }, "send");
		const b = h.session.prompt({ text: "echo context" }, "send");
		// arrives while the restart runs: it stays pending and is applied before the turn
		const third = policyWith(mode("append", "THIRD-MODE"));
		h.setPolicy(third);
		h.session.applyPolicy!(third, ["mode"]);
		expect((await Promise.all([a, b])).sort()).toEqual(["queued", "started"]);
		await h.session.waitForIdle();
		const last = replies(h).slice(-2);
		expect(last).toHaveLength(2);
		// both turns ran to the end in one new process: neither was cut off by a second restart
		expect(last.map(pid)[0]).not.toBe(first);
		expect(last.map(pid)[1]).toBe(last.map(pid)[0]);
		for (const r of last) {
			expect(r).toContain("LOAD:1");
			expect(r).toContain("THIRD-MODE");
		}
		await h.session.dispose();
	});
});
