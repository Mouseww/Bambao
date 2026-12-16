import type { McpImportCandidate } from "@bambao/protocol";
import { describe, expect, it } from "vitest";
import { candidateKey, importedToast, initialSelection } from "../src/lib/mcpImport.ts";

const candidate = (source: McpImportCandidate["source"], name: string, exists = false): McpImportCandidate => ({
	source,
	sourcePath: `~/${source}.json`,
	name,
	spec: { type: "stdio", command: "npx", args: [name] } as never,
	summary: `npx ${name}`,
	exists,
});

describe("MCP import dialog", () => {
	it("pre-checks a name found in several sources only at its first one", () => {
		const a = candidate("claude-code", "playwright");
		const b = candidate("opencode", "playwright");
		const c = candidate("codex", "github");
		const d = candidate("pi", "old", true);
		expect([...initialSelection([a, b, c, d])]).toEqual([candidateKey(a), candidateKey(c)]);
	});

	it("reports skipped servers in the toast only when there are some", () => {
		expect(importedToast({ imported: ["a", "b"], skipped: [] })).toEqual({ key: "imported", n: 2, m: 0 });
		expect(importedToast({ imported: ["a"], skipped: ["b"] })).toEqual({ key: "importedSkipped", n: 1, m: 1 });
	});
});
