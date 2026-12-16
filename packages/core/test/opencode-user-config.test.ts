// The user's own opencode MCP server names, read the way opencode 1.19.6 finds its config files.
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { opencodeUserMcpNames, stripJsonc } from "../src/agent/opencode/opencode-user-config.ts";

let root: string;

beforeAll(async () => {
	root = await mkdtemp(join(tmpdir(), "bambao-oc-config-"));
});

afterAll(async () => {
	if (root) await rm(root, { recursive: true, force: true });
});

describe("opencode user config", () => {
	it("strips comments and trailing commas but keeps strings", () => {
		expect(JSON.parse(stripJsonc('{ // c\n "a": "x // y", /* b */ "c": [1,], }'))).toEqual({ a: "x // y", c: [1] });
	});

	it("reads server names from the global, env and project configs, skipping broken files", async () => {
		const home = join(root, "home");
		const project = join(root, "repo", "pkg");
		await mkdir(join(home, ".config", "opencode"), { recursive: true });
		await mkdir(join(root, "repo", ".opencode"), { recursive: true });
		await mkdir(project, { recursive: true });
		await writeFile(join(home, ".config", "opencode", "opencode.jsonc"), '{\n // mine\n "mcp": { "github": { "type": "remote", "url": "https://x" }, },\n}');
		await writeFile(join(root, "repo", ".opencode", "opencode.json"), JSON.stringify({ mcp: { db: { type: "local", command: ["db"] } } }));
		await writeFile(join(project, "opencode.json"), "{ not json");
		const extra = join(root, "extra.json");
		await writeFile(extra, JSON.stringify({ mcp: { github: {}, search: {} } }));
		const names = opencodeUserMcpNames(project, { OPENCODE_CONFIG: extra }, home);
		expect(names.sort()).toEqual(["db", "github", "search"]);
		expect(opencodeUserMcpNames(join(root, "elsewhere"), {}, join(root, "nobody"))).toEqual([]);
	});
});
