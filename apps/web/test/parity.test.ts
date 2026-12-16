import { describe, expect, it } from "vitest";
import { agentLabel, appliesNextTurn, contextIsEstimate, joinRuntimes, noCompactReason, onlyBadge, onlySupported, runtimesAt } from "../src/lib/parity.ts";

describe("parity labels", () => {
	it("joins runtime names per language", () => {
		expect(joinRuntimes(["pi", "claude-code"], "zh")).toBe("PI、Claude Code");
		expect(joinRuntimes(["pi", "claude-code"], "en")).toBe("PI and Claude Code");
		expect(joinRuntimes(["pi", "codex", "acp"], "en")).toBe("PI, Codex and ACP");
		expect(joinRuntimes(["pi"], "en")).toBe("PI");
		expect(joinRuntimes([], "zh")).toBe("");
	});

	it("says which agents have rewind, fork and delete (screen 03)", () => {
		expect(onlySupported("rewind", "zh")).toBe("仅 PI、Claude Code 支持");
		expect(onlySupported("fork", "zh")).toBe("仅 PI、Claude Code 支持");
		expect(onlySupported("deleteMessage", "zh")).toBe("仅 PI 支持");
		expect(onlySupported("deleteMessage", "en")).toBe("Only PI supports this");
		expect(onlySupported("rewind", "en")).toBe("Only PI and Claude Code support this");
	});

	it("labels PI-only features (screens 02, 07)", () => {
		expect(onlyBadge("contextMode", "zh")).toBe("仅 PI");
		expect(onlyBadge("subscriptionLogin", "zh")).toBe("仅 PI");
		expect(onlyBadge("subscriptionLogin", "en")).toBe("PI only");
	});

	it("derives the lists used in the hints (screens 01, 06, 09)", () => {
		expect(joinRuntimes(runtimesAt("autoCompaction", "full", ["pi"]), "zh")).toBe("Claude Code、Codex、OpenCode");
		expect(joinRuntimes(runtimesAt("veil", "full", ["pi"]), "zh")).toBe("Claude Code、Codex");
		expect(joinRuntimes(runtimesAt("veil", "none"), "zh")).toBe("ACP");
		expect(joinRuntimes(runtimesAt("skillsNative", "full"), "zh")).toBe("PI、Claude Code、Codex、OpenCode");
		expect(joinRuntimes(runtimesAt("skillsNative", "none"), "zh")).toBe("ACP");
		expect(joinRuntimes(runtimesAt("compactThreshold", "partial"), "zh")).toBe("Claude Code、OpenCode、ACP");
		expect(joinRuntimes(runtimesAt("veil", "partial"), "zh")).toBe("OpenCode");
	});

	it("marks the context breakdown as an estimate outside PI or when the server says so (screen 04)", () => {
		expect(contextIsEstimate("pi", false)).toBe(false);
		expect(contextIsEstimate("pi", true)).toBe(true);
		expect(contextIsEstimate("claude-code", false)).toBe(true);
		expect(contextIsEstimate("codex", undefined)).toBe(true);
	});

	it("only non-PI agents apply settings from the next turn (screen 10)", () => {
		expect(appliesNextTurn("pi")).toBe(false);
		expect(appliesNextTurn(undefined)).toBe(false);
		expect(appliesNextTurn("claude-code")).toBe(true);
		expect(appliesNextTurn("acp")).toBe(true);
	});

	it("names the agent, or a neutral fallback while its name is unknown", () => {
		expect(agentLabel("Gemini CLI", "zh")).toBe("Gemini CLI");
		expect(agentLabel(undefined, "zh")).toBe("这个 Agent");
		expect(agentLabel("  ", "en")).toBe("this agent");
	});

	it("explains missing compaction on ACP as waiting for a usage report", () => {
		expect(noCompactReason("acp")).toBe("noCompactUntilUsage");
		expect(noCompactReason("pi")).toBe("noCompact");
		expect(noCompactReason(undefined)).toBe("noCompact");
	});
});
