// Claude Code launch policy: the pure builders (cc-policy.ts), the generated skills plugin (cc-skills-plugin.ts), and
// ClaudeCodeSession applying a policy against a fake Agent SDK (no real CLI needed).
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ModePolicy } from "@bambao/plugin-sdk";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NO_VEIL, type LaunchPolicy } from "../src/agent/launch-policy.ts";
import { CC_AUTOCOMPACT_PCT_ENV, ccCompactionEnv, ccCompactionSettings, ccModeTools, ccNeedsStaticContext, ccPluginsOption, ccSystemPrompt, ccVeilEnv, classifyCcPolicy } from "../src/agent/claude-code/cc-policy.ts";
import { ensureSkillsPlugin, skillLinks, skillsPluginDir } from "../src/agent/claude-code/cc-skills-plugin.ts";

// ---------- fake Agent SDK ----------

interface FakeQuery {
	options: any;
	flags: any[];
	closed: boolean;
}
const queries: FakeQuery[] = [];

vi.mock("@anthropic-ai/claude-agent-sdk", () => ({
	query: ({ prompt, options }: { prompt: AsyncIterable<any>; options: any }) => {
		const record: FakeQuery = { options, flags: [], closed: false };
		queries.push(record);
		let stop: (() => void) | undefined;
		const stopped = new Promise<void>((resolve) => (stop = resolve));
		const input = prompt[Symbol.asyncIterator]();
		async function* run(): AsyncGenerator<any> {
			while (!record.closed) {
				const next = await Promise.race([input.next(), stopped.then(() => ({ done: true, value: undefined }))]);
				if (next.done || record.closed) return;
				yield { type: "result", subtype: "success", result: "ok" };
			}
		}
		const it = run();
		return Object.assign(it, {
			close: () => {
				record.closed = true;
				stop?.();
			},
			interrupt: async () => undefined,
			applyFlagSettings: async (s: any) => void record.flags.push(s),
			getContextUsage: async () => ({ totalTokens: 0, maxTokens: 0, categories: [] }),
			mcpServerStatus: async () => [],
			setModel: async () => undefined,
			setPermissionMode: async () => undefined,
		});
	},
}));

const { ClaudeCodeSession } = await import("../src/agent/claude-code/cc-session.ts");
const { PermissionGate } = await import("../src/permission-gate.ts");

// ---------- helpers ----------

const mode = (compose: ModePolicy["compose"], tools: string[] = [], prompt = "Be a reviewer."): ModePolicy => ({ id: "m", title: "M", compose, prompt, tools });
const policyOf = (over: Partial<LaunchPolicy> = {}): LaunchPolicy => ({ autoCompaction: true, compactPercent: 80, mode: null, veil: NO_VEIL, skillDirs: [], mcpServers: [], ...over });
const VEIL_ON = { enabled: true, relayBaseUrl: "http://127.0.0.1:4100/" };

let root: string;
beforeAll(async () => {
	root = await mkdtemp(join(tmpdir(), "bambao-ccpolicy-"));
});
afterAll(async () => {
	// Links only: rm does not follow junctions or symlinks into the skill folders.
	await rm(root, { recursive: true, force: true });
});

// ---------- pure builders ----------

describe("classifyCcPolicy", () => {
	it("applies auto-compaction live on a running process, the rest next turn, MCP unsupported", () => {
		expect(classifyCcPolicy(["autoCompaction", "compactPercent", "mode", "veil", "skills", "mcp"], true)).toEqual({
			live: ["autoCompaction"],
			nextTurn: ["compactPercent", "mode", "veil", "skills"],
			unsupported: ["mcp"],
		});
	});
	it("puts auto-compaction on the next turn when no process runs", () => {
		expect(classifyCcPolicy(["autoCompaction"], false)).toEqual({ live: [], nextTurn: ["autoCompaction"], unsupported: [] });
	});
});

describe("compaction", () => {
	it("passes the switch as flag settings", () => {
		expect(ccCompactionSettings(policyOf({ autoCompaction: false }))).toEqual({ autoCompactEnabled: false });
	});
	it("sets the threshold only when compaction is on and below the whole window", () => {
		expect(ccCompactionEnv(policyOf({ compactPercent: 70 }))).toEqual({ [CC_AUTOCOMPACT_PCT_ENV]: "70" });
		expect(ccCompactionEnv(policyOf({ compactPercent: 100 }))).toEqual({});
		expect(ccCompactionEnv(policyOf({ autoCompaction: false, compactPercent: 70 }))).toEqual({});
	});
});

describe("ccVeilEnv", () => {
	it("routes a native login through the relay", () => {
		expect(ccVeilEnv(policyOf({ veil: VEIL_ON }), { native: true, currentBaseUrl: undefined })).toEqual({ ANTHROPIC_BASE_URL: "http://127.0.0.1:4100/__veil/anthropic" });
	});
	it("leaves gateway runs, custom endpoints and a disabled or stopped relay alone", () => {
		expect(ccVeilEnv(policyOf({ veil: VEIL_ON }), { native: false, currentBaseUrl: undefined })).toEqual({});
		expect(ccVeilEnv(policyOf({ veil: VEIL_ON }), { native: true, currentBaseUrl: "https://proxy.example" })).toEqual({});
		expect(ccVeilEnv(policyOf({ veil: { enabled: false, relayBaseUrl: "http://127.0.0.1:1" } }), { native: true, currentBaseUrl: undefined })).toEqual({});
		expect(ccVeilEnv(policyOf({ veil: { enabled: true, relayBaseUrl: null } }), { native: true, currentBaseUrl: undefined })).toEqual({});
	});
});

describe("ccModeTools", () => {
	const all = ["Bash", "Read", "Edit", "MultiEdit", "Write", "Grep", "Glob", "WebFetch", "WebSearch", "ExitPlanMode", "NotebookEdit"];
	it("keeps every tool without a whitelist", () => {
		expect(ccModeTools(all, null)).toEqual(all);
		expect(ccModeTools(all, mode("append"))).toEqual(all);
	});
	it("maps canonical names to Claude Code's tools and always keeps ExitPlanMode", () => {
		expect(ccModeTools(all, mode("append", ["read", "grep", "find", "edit"]))).toEqual(["Read", "Edit", "MultiEdit", "Grep", "Glob", "ExitPlanMode"]);
	});
	it("returns a new list", () => {
		const tools = ["Read"];
		expect(ccModeTools(tools, null)).not.toBe(tools);
	});
});

describe("ccSystemPrompt", () => {
	const base = { staticContext: "# Memory\nfacts", environment: "", cwd: "/w" };
	it("keeps the preset without a mode", () => {
		expect(ccSystemPrompt({ ...base, mode: null })).toEqual({ type: "preset", preset: "claude_code", append: "# Memory\nfacts", snapshot: false });
	});
	it("appends the mode to the preset", () => {
		expect(ccSystemPrompt({ ...base, mode: mode("append"), environment: "peer" })).toEqual({ type: "preset", preset: "claude_code", append: "Be a reviewer.\n\n# Memory\nfacts\n\npeer", snapshot: false });
	});
	it("replaces the preset with mode, context and working directory", () => {
		expect(ccSystemPrompt({ ...base, mode: mode("replace") })).toBe("Be a reviewer.\n\n# Memory\nfacts\n\n# Environment\nWorking directory: /w");
	});
	it("strict keeps only the mode and the working directory", () => {
		expect(ccSystemPrompt({ ...base, mode: mode("strict") })).toBe("Be a reviewer.\n\n# Environment\nWorking directory: /w");
		expect(ccNeedsStaticContext(mode("strict"))).toBe(false);
		expect(ccNeedsStaticContext(mode("replace"))).toBe(true);
		expect(ccNeedsStaticContext(null)).toBe(true);
	});
	it("treats an empty mode body as no mode", () => {
		expect(typeof ccSystemPrompt({ ...base, mode: mode("strict", [], "  ") })).toBe("object");
		expect(ccNeedsStaticContext(mode("strict", [], " "))).toBe(true);
	});
});

describe("ccPluginsOption", () => {
	it("passes a local plugin that does not read MCP servers", () => {
		expect(ccPluginsOption("/p")).toEqual({ plugins: [{ type: "local", path: "/p", skipMcpDiscovery: true }] });
		expect(ccPluginsOption(undefined)).toEqual({});
	});
});

// ---------- skills plugin ----------

describe("skills plugin", () => {
	async function skill(name: string): Promise<string> {
		const dir = join(root, "skills-src", name);
		await mkdir(dir, { recursive: true });
		await writeFile(join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: ${name} skill\n---\nbody\n`);
		return dir;
	}

	it("dedupes by folder name and sorts", () => {
		expect(skillLinks(["/a/zeta/", "/b/alpha", "/c/zeta"]).map((l) => l.name)).toEqual(["alpha", "zeta"]);
		expect(skillLinks([])).toEqual([]);
	});

	it("builds a manifest and one link per skill, readable through the link", async () => {
		const dataDir = join(root, "data");
		const dirs = [await skill("pdf"), await skill("review")];
		const dir = await ensureSkillsPlugin(dataDir, dirs);
		expect(dir).toBe(skillsPluginDir(dataDir, skillLinks(dirs)));
		expect(JSON.parse(await readFile(join(dir!, ".claude-plugin", "plugin.json"), "utf8"))).toMatchObject({ name: "bambao" });
		expect(await readFile(join(dir!, "skills", "pdf", "SKILL.md"), "utf8")).toContain("name: pdf");
		expect(await readFile(join(dir!, "skills", "review", "SKILL.md"), "utf8")).toContain("name: review");
		// Idempotent, and concurrent callers share a build.
		const again = await Promise.all([ensureSkillsPlugin(dataDir, dirs), ensureSkillsPlugin(dataDir, [...dirs].reverse())]);
		expect(again).toEqual([dir, dir]);
	});

	it("gives a different skill set its own folder and nothing for no skills", async () => {
		const dataDir = join(root, "data");
		const one = await ensureSkillsPlugin(dataDir, [await skill("pdf")]);
		const two = await ensureSkillsPlugin(dataDir, [await skill("pdf"), await skill("review")]);
		expect(one).not.toBe(two);
		expect(await ensureSkillsPlugin(dataDir, [])).toBeUndefined();
	});
});

// ---------- the session ----------

describe("ClaudeCodeSession launch policy", () => {
	let current: LaunchPolicy;
	let policyReads: number;
	let warnings: string[];

	beforeEach(() => {
		queries.length = 0;
		current = policyOf();
		policyReads = 0;
		warnings = [];
	});

	function session() {
		const plugins = {
			externalView: async () => ({ tools: [], mcpServers: [] }),
			collectContextExternal: async () => ({ static: { sections: { Memory: "facts" }, guidelines: [] }, turn: [] }),
		};
		const services = {
			bus: { open: () => ({ url: "http://127.0.0.1:1/mcp", token: "t", close: () => undefined }) },
			relay: { grant: () => ({ baseUrl: "", token: "", revoke: () => undefined }) },
			plugins,
			gateway: () => undefined,
			dataDir: join(root, "session-data"),
			log: { info: () => undefined, warn: (m: string) => void warnings.push(m) },
		};
		const init = {
			cwd: root,
			gateway: { mode: "native" as const },
			permission: new PermissionGate(),
			ui: { context: () => ({}) },
			policy: async () => {
				policyReads++;
				return current;
			},
		};
		return new ClaudeCodeSession({ id: "s1", nativeId: "s1", cwd: root, resume: false, init: init as never, services: services as never, model: { provider: "claude-code", id: "claude-sonnet" }, history: [] });
	}

	it("starts with the policy's compaction, prompt, tools, veil and skills", async () => {
		const dir = join(root, "skills-src", "pdf");
		current = policyOf({ compactPercent: 60, autoCompaction: true, mode: mode("strict", ["read"]), veil: VEIL_ON, skillDirs: [dir] });
		const s = session();
		await s.run({ text: "hi" });
		const { options } = queries[0]!;
		expect(policyReads).toBe(1);
		expect(options.settings).toEqual({ autoCompactEnabled: true });
		expect(options.env[CC_AUTOCOMPACT_PCT_ENV]).toBe("60");
		expect(options.env.ANTHROPIC_BASE_URL).toBe(process.env.ANTHROPIC_BASE_URL ?? "http://127.0.0.1:4100/__veil/anthropic");
		expect(options.systemPrompt).toBe(`Be a reviewer.\n\n# Environment\nWorking directory: ${root}`);
		expect(options.tools).toEqual(["Read", "ExitPlanMode"]);
		expect(options.plugins).toEqual([{ type: "local", path: expect.stringContaining("skills-plugin"), skipMcpDiscovery: true }]);
		await s.dispose();
	});

	it("applies auto-compaction live and restarts for next-turn keys at the next prompt only", async () => {
		const s = session();
		await s.run({ text: "one" });
		expect(queries).toHaveLength(1);

		current = policyOf({ autoCompaction: false });
		expect(s.applyPolicy(current, ["autoCompaction"])).toEqual({ live: ["autoCompaction"], nextTurn: [], unsupported: [] });
		await vi.waitFor(() => expect(queries[0]!.flags).toEqual([{ autoCompactEnabled: false }]));
		await s.run({ text: "two" });
		expect(queries).toHaveLength(1);

		current = policyOf({ autoCompaction: false, mode: mode("replace") });
		expect(s.applyPolicy(current, ["mode"]).nextTurn).toEqual(["mode"]);
		expect(queries[0]!.closed).toBe(false);
		await s.run({ text: "three" });
		expect(queries).toHaveLength(2);
		expect(queries[0]!.closed).toBe(true);
		expect(policyReads).toBe(2);
		// The new process resumes the same transcript with the new prompt.
		expect(queries[1]!.options.resume).toBe("s1");
		expect(typeof queries[1]!.options.systemPrompt).toBe("string");
		expect(queries[1]!.options.settings).toEqual({ autoCompactEnabled: false });
		await s.dispose();
	});

	it("shares one process start between concurrent prompts, and one policy restart", async () => {
		const s = session();
		await Promise.all([s.prompt({ text: "a" }, "send"), s.prompt({ text: "b" }, "send")]);
		expect(queries).toHaveLength(1);
		await s.waitForIdle();
		current = policyOf({ mode: mode("replace") });
		s.applyPolicy(current, ["mode"]);
		await Promise.all([s.prompt({ text: "c" }, "send"), s.prompt({ text: "d" }, "send")]);
		expect(queries).toHaveLength(2);
		expect(policyReads).toBe(2);
		await s.dispose();
	});

	it("keeps a change applied while the process restarts pending for the next turn", async () => {
		const s = session();
		await s.run({ text: "one" });
		current = policyOf({ mode: mode("replace") });
		s.applyPolicy(current, ["mode"]);
		const read = (s as any).initOpts.policy as () => Promise<LaunchPolicy>;
		let injected = false;
		(s as any).initOpts.policy = async () => {
			const value = await read();
			if (!injected) {
				injected = true;
				// Arrives after this start read its policy: the started process does not have it.
				s.applyPolicy(policyOf({ mode: mode("append") }), ["mode"]);
			}
			return value;
		};
		await s.run({ text: "two" });
		expect(queries).toHaveLength(2);
		await s.run({ text: "three" });
		expect(queries).toHaveLength(3);
		await s.dispose();
	});

	it("applies the mode whitelist to peer tools without asking", async () => {
		const s = session();
		const gate = (s as any).gate as InstanceType<typeof PermissionGate>;
		let asked = 0;
		gate.ask = async () => {
			asked++;
			return "allow";
		};
		(s as any).peer = { name: "box", url: "http://127.0.0.1:9/peer-mcp", token: "t" };
		gate.modeTools = ["read"];
		const signal = new AbortController().signal;
		expect(await (s as any).canUseTool("mcp__peer__bash", { command: "ls" }, signal)).toMatchObject({ behavior: "deny" });
		expect(await (s as any).canUseTool("mcp__peer__read", { path: "a" }, signal)).toMatchObject({ behavior: "allow" });
		expect(await (s as any).preToolUse({ tool_name: "mcp__peer__write", tool_input: {} })).toMatchObject({ hookSpecificOutput: { permissionDecision: "deny" } });
		expect(await (s as any).preToolUse({ tool_name: "mcp__peer__read", tool_input: {} })).toMatchObject({ hookSpecificOutput: { permissionDecision: "allow" } });
		gate.modeTools = undefined;
		expect(await (s as any).canUseTool("mcp__peer__bash", { command: "ls" }, signal)).toMatchObject({ behavior: "allow" });
		expect(asked).toBe(0);
		await s.dispose();
	});

	it("needs no restart when nothing runs, and starts on defaults when the policy fails", async () => {
		const s = session();
		expect(s.applyPolicy(policyOf({ autoCompaction: false }), ["autoCompaction", "mcp"])).toEqual({ live: [], nextTurn: ["autoCompaction"], unsupported: ["mcp"] });
		current = undefined as never;
		const failing = session();
		(failing as any).initOpts.policy = async () => {
			throw new Error("boom");
		};
		await failing.run({ text: "hi" });
		expect(queries[0]!.options.settings).toBeUndefined();
		expect(queries[0]!.options.systemPrompt).toMatchObject({ type: "preset" });
		expect(warnings.some((w) => w.includes("boom"))).toBe(true);
		await failing.dispose();
		await s.dispose();
	});
});
