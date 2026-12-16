// The launch policy as Codex settings (docs/runtime-parity-impl-plan.md 2.B).
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ModePolicy } from "@bambao/plugin-sdk";
import { afterAll, describe, expect, it, vi } from "vitest";
import { bracketText, compactTokenLimit, policyKeys, syncSkillLinks, threadInstructions, toolToggles, veilUpstreamOf, withPolicyKeys } from "../src/agent/codex/codex-policy.ts";
import { NO_VEIL, type LaunchPolicy } from "../src/agent/launch-policy.ts";

const basePolicy: LaunchPolicy = { autoCompaction: true, compactPercent: 80, mode: null, veil: NO_VEIL, skillDirs: [], mcpServers: [] };
const mode = (compose: ModePolicy["compose"], tools: string[] = []): ModePolicy => ({ id: "m", title: "M", compose, prompt: "MODE PROMPT", tools });

describe("compaction limit", () => {
	it("is the percent of the window", () => {
		expect(compactTokenLimit(true, 80, 200_000)).toBe(160_000);
		expect(compactTokenLimit(true, 33, 1000)).toBe(330);
	});
	it("goes far above the window when compaction is off", () => {
		expect(compactTokenLimit(false, 80, 200_000)).toBe(2_000_000);
		expect(compactTokenLimit(false, 80, undefined)).toBeGreaterThan(100_000_000);
	});
	it("is left to Codex while the window is unknown", () => {
		expect(compactTokenLimit(true, 80, undefined)).toBeUndefined();
		expect(compactTokenLimit(true, 80, 0)).toBeUndefined();
	});
});

describe("tool whitelist", () => {
	it("changes nothing without a whitelist", () => {
		expect(toolToggles([])).toEqual({ top: {}, features: {} });
	});
	it("turns off what the whitelist leaves out", () => {
		expect(toolToggles(["read"])).toEqual({
			top: { web_search: '"disabled"' },
			features: { shell_tool: "false", unified_exec: "false", image_generation: "false" },
		});
	});
	it("keeps shell and web search when listed", () => {
		expect(toolToggles(["bash", "web_search"])).toEqual({ top: {}, features: { view_image: "false", image_generation: "false" } });
	});
});

describe("veil upstream", () => {
	it("tells ChatGPT sign-in from an API key", () => {
		expect(veilUpstreamOf({ auth_mode: "chatgpt", tokens: {} })).toBe("chatgpt-codex");
		expect(veilUpstreamOf({ auth_mode: "apikey", OPENAI_API_KEY: "sk" })).toBe("openai");
		expect(veilUpstreamOf({ OPENAI_API_KEY: null, tokens: { id_token: "x" } })).toBe("chatgpt-codex");
		expect(veilUpstreamOf({ OPENAI_API_KEY: "sk" })).toBe("openai");
		expect(veilUpstreamOf(undefined)).toBe("openai");
	});
});

describe("policy keys", () => {
	it("is empty without a policy", () => {
		expect(policyKeys({ policy: undefined, window: 1000, nativeUpstream: "openai" })).toEqual({ top: {}, features: {} });
	});
	it("routes Codex' own login through the veil relay", () => {
		const policy = { ...basePolicy, veil: { enabled: true, relayBaseUrl: "http://127.0.0.1:7000" } };
		expect(policyKeys({ policy, window: 1000, nativeUpstream: "chatgpt-codex" }).top).toEqual({
			model_auto_compact_token_limit: "800",
			openai_base_url: '"http://127.0.0.1:7000/__veil/chatgpt-codex"',
		});
		// On a Bambao gateway the veil is not routed here.
		expect(policyKeys({ policy, window: 1000, nativeUpstream: undefined }).top).toEqual({ model_auto_compact_token_limit: "800" });
	});
	it("leaves the veil out while redaction is off", () => {
		const policy = { ...basePolicy, veil: { enabled: false, relayBaseUrl: "http://127.0.0.1:7000" } };
		expect(policyKeys({ policy, window: undefined, nativeUpstream: "openai" }).top).toEqual({});
	});
	it("adds the whitelist toggles", () => {
		const keys = policyKeys({ policy: { ...basePolicy, mode: mode("append", ["bash"]) }, window: undefined, nativeUpstream: undefined });
		expect(keys.top).toEqual({ web_search: '"disabled"' });
		expect(keys.features).toEqual({ view_image: "false", image_generation: "false" });
	});
});

describe("TOML placement", () => {
	it("ignores brackets inside strings and comments when measuring an array value", () => {
		expect(bracketText(`x = ["a]", 'b[', "c\\"]"] # ]]`)).toBe(`x = ["", "", ""] `);
		const user = ['args = ["--x=]", \'[lit\', "q\\"]"]', "web_search = \"live\"", "[other]", "k = 1"].join("\n");
		const out = withPolicyKeys(user, { top: { web_search: '"disabled"' }, features: {} });
		// The array ended on its own line, so the user's web_search below it is recognised and replaced.
		expect(out.split("\n")).toEqual(['web_search = "disabled"', 'args = ["--x=]", \'[lit\', "q\\"]"]', "[other]", "k = 1"]);
	});

	it("does not treat inherited object names as policy keys", () => {
		const user = ['toString = "kept"', 'constructor = "kept"'].join("\n");
		expect(withPolicyKeys(user, { top: { web_search: '"disabled"' }, features: {} })).toBe(['web_search = "disabled"', user].join("\n"));
	});
});

describe("thread instructions", () => {
	it("keeps Bambao's context without a mode", () => {
		expect(threadInstructions(null, "CTX", "")).toEqual({ developerInstructions: "CTX" });
		expect(threadInstructions(null, "", "")).toEqual({ developerInstructions: null });
	});
	it("puts an appended mode ahead of the context", () => {
		expect(threadInstructions(mode("append"), "CTX", "PEER")).toEqual({ developerInstructions: "MODE PROMPT\n\nCTX\n\nPEER" });
	});
	it("replaces the base prompt for replace and strict", () => {
		expect(threadInstructions(mode("replace"), "CTX", "")).toEqual({ developerInstructions: "CTX", baseInstructions: "MODE PROMPT" });
		expect(threadInstructions(mode("strict"), "CTX", "")).toEqual({ developerInstructions: null, baseInstructions: "MODE PROMPT" });
		expect(threadInstructions(mode("strict"), "CTX", "PEER")).toEqual({ developerInstructions: "PEER", baseInstructions: "MODE PROMPT" });
	});
	it("ignores a mode with an empty prompt", () => {
		expect(threadInstructions({ ...mode("replace"), prompt: "  " }, "CTX", "")).toEqual({ developerInstructions: "CTX" });
	});
});

describe("skill links", () => {
	const roots: string[] = [];
	afterAll(async () => {
		for (const r of roots) await rm(r, { recursive: true, force: true });
	});

	it("links skill folders into the home and removes stale links, leaving real folders alone", async () => {
		const root = await mkdtemp(join(tmpdir(), "bambao-codex-skills-"));
		roots.push(root);
		const home = join(root, "home");
		const one = join(root, "src", "one");
		const two = join(root, "src", "two");
		for (const dir of [one, two]) {
			await mkdir(dir, { recursive: true });
			await writeFile(join(dir, "SKILL.md"), "---\nname: x\n---\n");
		}
		await mkdir(join(home, "skills", ".system"), { recursive: true });

		await syncSkillLinks(home, [one, two]);
		expect((await readdir(join(home, "skills"))).sort()).toEqual([".system", "one", "two"]);
		expect(await readdir(join(home, "skills", "one"))).toEqual(["SKILL.md"]);

		await syncSkillLinks(home, [two]);
		expect((await readdir(join(home, "skills"))).sort()).toEqual([".system", "two"]);
		// The source folder behind a removed link is untouched.
		expect(await readdir(one)).toEqual(["SKILL.md"]);

		await syncSkillLinks(home, []);
		expect(await readdir(join(home, "skills"))).toEqual([".system"]);
		expect(await readdir(two)).toEqual(["SKILL.md"]);
	});
});

describe("CodexSession policy restart", () => {
	it("shares one restart between concurrent callers and keeps a change applied meanwhile pending", async () => {
		const { CodexSession } = await import("../src/agent/codex/codex-session.ts");
		const s = new CodexSession({ id: "c1", cwd: tmpdir(), init: { permission: {} } as never, services: {} as never, model: { provider: "codex", id: "gpt" } });
		const raw = s as unknown as Record<string, unknown>;
		let finish: () => void = () => {};
		const replace = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
		raw.replaceProcess = replace;
		s.applyPolicy({ ...basePolicy, mode: mode("replace") }, ["mode"]);
		const apply = () => (raw.applyPendingPolicy as () => Promise<void>).call(s);
		const both = Promise.all([apply(), apply()]);
		await vi.waitFor(() => expect(replace).toHaveBeenCalledTimes(1));
		const later = { ...basePolicy, mode: mode("append") };
		s.applyPolicy(later, ["mode"]);
		finish();
		await both;
		expect(replace).toHaveBeenCalledTimes(1);
		expect(raw.pendingPolicy).toBe(later);
		const again = apply();
		await vi.waitFor(() => expect(replace).toHaveBeenCalledTimes(2));
		finish();
		await again;
		expect(raw.pendingPolicy).toBeUndefined();
	});
});
