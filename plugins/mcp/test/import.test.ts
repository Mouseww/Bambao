import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { McpImportCandidate } from "@bambao/protocol";
import { displayPath, maskUrl, parseImportKeys, publicCandidates, scanImports, selectImports, summarize } from "../src/import.ts";
import { stripJsonc } from "../src/import-sources.ts";
import { forwardedServers } from "../src/index.ts";
import { MASK } from "../src/spec.ts";

function put(path: string, text: string): void {
	mkdirSync(join(path, ".."), { recursive: true });
	writeFileSync(path, text);
}

function fixture() {
	const home = mkdtempSync(join(tmpdir(), "mcp-import-"));
	const work = join(home, "work", "app");
	const agentDir = join(home, ".pi", "agent");
	mkdirSync(work, { recursive: true });
	put(
		join(home, ".claude.json"),
		JSON.stringify({
			mcpServers: { github: { command: "npx", args: ["@modelcontextprotocol/server-github"], env: { GITHUB_TOKEN: "ghp_secret" } } },
			projects: { [work.replace(/\\/g, "/")]: { mcpServers: { playwright: { type: "stdio", command: "npx", args: ["@playwright/mcp"] } } }, "/elsewhere": { mcpServers: { other: { command: "x" } } } },
		}),
	);
	put(join(work, ".mcp.json"), JSON.stringify({ mcpServers: { docs: { type: "http", url: "https://docs.test/mcp", headers: { Authorization: "Bearer abc" } } } }));
	put(
		join(home, ".codex", "config.toml"),
		[
			'model = "gpt-5"',
			"[mcp_servers.filesystem]",
			'command = "npx"',
			'args = ["@modelcontextprotocol/server-filesystem"]',
			"[mcp_servers.memory]",
			'command = "npx"',
			'args = ["@modelcontextprotocol/server-memory"]',
			"[mcp_servers.remote]",
			'url = "https://r.test/mcp"',
			'bearer_token_env_var = "R_TOKEN"',
		].join("\n"),
	);
	put(
		join(home, ".config", "opencode", "opencode.jsonc"),
		`{
		// comment with "quotes"
		"mcp": {
			"context7": { "type": "remote", "url": "https://mcp.context7.com/mcp", },
			"local": { "type": "local", "command": ["uvx", "srv", "--flag"], "environment": { "K": "v" } }, /* tail */
		},
	}`,
	);
	put(join(agentDir, "mcp.json"), JSON.stringify({ mcpServers: { sqlite: { command: "uvx", args: ["mcp-server-sqlite"], description: "db" } } }));
	return { home, work, agentDir };
}

describe("MCP import scan", () => {
	it("finds servers in every supported tool, with display paths and the exists flag", () => {
		const { home, work, agentDir } = fixture();
		const list = scanImports({ home, agentDir, workspaces: [work], existing: new Set(["memory", "sqlite"]) });
		const brief = list.map((c) => [c.source, c.sourcePath, c.name, c.summary, c.exists]);
		expect(brief).toEqual([
			["claude-code", "~/.claude.json", "github", "npx @modelcontextprotocol/server-github", false],
			["claude-code", "~/.claude.json", "playwright", "npx @playwright/mcp", false],
			["claude-project", "~/work/app/.mcp.json", "docs", "https://docs.test/mcp", false],
			["codex", "~/.codex/config.toml", "filesystem", "npx @modelcontextprotocol/server-filesystem", false],
			["codex", "~/.codex/config.toml", "memory", "npx @modelcontextprotocol/server-memory", true],
			["codex", "~/.codex/config.toml", "remote", "https://r.test/mcp", false],
			["opencode", "~/.config/opencode/opencode.jsonc", "context7", "https://mcp.context7.com/mcp", false],
			["opencode", "~/.config/opencode/opencode.jsonc", "local", "uvx srv --flag", false],
			["pi", "~/.pi/agent/mcp.json", "sqlite", "uvx mcp-server-sqlite", true],
		]);
		const byName = Object.fromEntries(list.map((c) => [c.name, c.spec]));
		expect(byName.remote?.headers).toEqual({ Authorization: "Bearer ${R_TOKEN}" });
		expect(byName.local).toMatchObject({ type: "stdio", command: "uvx", args: ["srv", "--flag"], env: { K: "v" } });
		expect(byName.sqlite?.description).toBe("db");
	});

	it("masks secret env and header values for the client", () => {
		const { home, work, agentDir } = fixture();
		const shown = publicCandidates(scanImports({ home, agentDir, workspaces: [work], existing: new Set() }));
		expect(shown.find((c) => c.name === "github")?.spec.env).toEqual({ GITHUB_TOKEN: MASK });
		expect(shown.find((c) => c.name === "docs")?.spec.headers).toEqual({ Authorization: MASK });
	});

	it("masks secret args, URL credentials and the summary, but apply keeps the real spec", () => {
		const { home, work, agentDir } = fixture();
		put(
			join(work, ".mcp.json"),
			JSON.stringify({
				mcpServers: {
					cli: { command: "srv", args: ["--token", "t0ps3cret", "--api-key=k3y", "-k", "kk", "--header", "Authorization: Bearer abc.def", "sk-ant-api03-abcdef", "ghp_abcdefghijklmnop", "--flag"] },
					web: { type: "http", url: "https://user:pw@docs.test/mcp?key=abc&x=1" },
				},
			}),
		);
		const list = scanImports({ home, agentDir, workspaces: [work], existing: new Set() });
		const shown = publicCandidates(list);
		const cli = shown.find((c) => c.name === "cli");
		const web = shown.find((c) => c.name === "web");
		expect(cli?.spec.args).toEqual(["--token", MASK, `--api-key=${MASK}`, "-k", MASK, "--header", `Authorization: Bearer ${MASK}`, MASK, MASK, "--flag"]);
		expect(web?.spec.url).toBe(`https://${MASK}@docs.test/mcp?key=${MASK}&x=${MASK}`);
		for (const c of [...shown, ...list]) {
			for (const secret of ["t0ps3cret", "k3y", "abc.def", "sk-ant", "ghp_abc", "pw@", "key=abc"]) expect(c.summary).not.toContain(secret);
		}
		const { picked } = selectImports(list, [{ source: "claude-project", sourcePath: "~/work/app/.mcp.json", name: "cli" }]);
		expect(picked[0]?.spec.args?.[1]).toBe("t0ps3cret");
	});

	it("returns nothing for an empty home and skips malformed files without throwing", () => {
		const home = mkdtempSync(join(tmpdir(), "mcp-import-empty-"));
		const opts = { home, agentDir: join(home, ".pi", "agent"), workspaces: [home], existing: new Set<string>() };
		expect(scanImports(opts)).toEqual([]);
		put(join(home, ".claude.json"), "{ not json");
		put(join(home, ".codex", "config.toml"), "[mcp_servers.x\ncommand =");
		put(join(home, ".config", "opencode", "opencode.json"), '{"mcp": 5}');
		put(join(home, ".mcp.json"), JSON.stringify({ mcpServers: { "bad name!": { command: "x" }, nocmd: {}, ok: { command: "x" } } }));
		put(join(home, ".pi", "agent", "mcp.json"), "[]");
		expect(scanImports(opts).map((c) => c.name)).toEqual(["ok"]);
	});
});

describe("MCP import apply", () => {
	it("re-selects by key, skips existing names and duplicates in one batch", () => {
		const { home, work, agentDir } = fixture();
		const list = scanImports({ home, agentDir, workspaces: [work], existing: new Set(["memory"]) });
		const keys = parseImportKeys(
			list.filter((c) => ["github", "memory", "sqlite"].includes(c.name)).map(({ source, sourcePath, name }) => ({ source, sourcePath, name })),
		);
		const dupe = { source: "pi" as const, sourcePath: "~/.pi/agent/mcp.json", name: "github" };
		const first = list[0] as McpImportCandidate;
		const { picked, skipped } = selectImports([...list, { ...first, ...dupe }], [...keys, dupe]);
		expect(picked.map((p) => p.name)).toEqual(["github", "sqlite"]);
		expect(picked[0]?.spec.env).toEqual({ GITHUB_TOKEN: "ghp_secret" });
		expect(skipped.sort()).toEqual(["github", "memory"]);
	});

	it("rejects malformed keys", () => {
		expect(() => parseImportKeys("x")).toThrow();
		expect(() => parseImportKeys([{ source: "codex" }])).toThrow();
	});
});

describe("helpers", () => {
	it("shortens paths under home and summarizes specs", () => {
		const home = join(tmpdir(), "h");
		expect(displayPath(join(home, ".codex", "config.toml"), home)).toBe("~/.codex/config.toml");
		expect(displayPath(join(tmpdir(), "other.json"), home)).toBe(join(tmpdir(), "other.json").replace(/\\/g, "/"));
		expect(summarize({ type: "stdio", command: "npx", args: ["a", "b"] })).toBe("npx a b");
	});

	it("strips JSONC comments and trailing commas but not inside strings", () => {
		expect(JSON.parse(stripJsonc('{"a": "http://x//y", /* c */ "b": [1,],}'))).toEqual({ a: "http://x//y", b: [1] });
	});

	it("forwards PI servers to non-PI runtimes; Bambao's own entry wins and disabled ones drop", () => {
		const own = { a: { type: "stdio" as const, command: "own" }, off: { type: "stdio" as const, command: "x", enabled: false } };
		const pi = { a: { type: "stdio" as const, command: "pi" }, b: { type: "http" as const, url: "https://b" } };
		expect(forwardedServers(own, pi)).toEqual({ a: { type: "stdio", command: "own" }, b: { type: "http", url: "https://b" } });
	});
});

describe("maskUrl", () => {
	it("masks key-like path segments, userinfo and query values but keeps plain words", () => {
		expect(maskUrl("https://u:p@mcp.example.com/v1/aB3dE5gH7jK9mN1pQ/mcp?key=secret")).toBe(
			`https://${MASK}@mcp.example.com/v1/${MASK}/mcp?key=${MASK}`,
		);
		expect(maskUrl("https://mcp.context7.com/mcp")).toBe("https://mcp.context7.com/mcp");
		expect(maskUrl("https://x.dev/servers/filesystem-readonly")).toBe("https://x.dev/servers/filesystem-readonly");
	});
});
