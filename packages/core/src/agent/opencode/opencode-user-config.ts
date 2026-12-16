// Names of the MCP servers in the user's own opencode configuration. opencode merges those files under the
// OPENCODE_CONFIG_CONTENT Bambao passes, so their servers reach the chat too; the mode whitelist needs their names to
// switch them off. Read the way opencode 1.19.6 finds its config: the global directory (`config.json`,
// `opencode.json`, `opencode.jsonc`), OPENCODE_CONFIG, OPENCODE_CONFIG_DIR, and `opencode.json(c)` plus
// `.opencode/opencode.json(c)` from the working directory upwards. Reading a file opencode would skip only denies more.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

const PROJECT_FILES = ["opencode.jsonc", "opencode.json"];
const GLOBAL_FILES = ["config.json", "opencode.json", "opencode.jsonc"];

/** Drops `//` and block comments and trailing commas outside strings (opencode.jsonc). */
export function stripJsonc(text: string): string {
	let out = "";
	let i = 0;
	while (i < text.length) {
		const ch = text[i];
		if (ch === '"') {
			let end = i + 1;
			while (end < text.length && text[end] !== '"') end += text[end] === "\\" ? 2 : 1;
			out += text.slice(i, end + 1);
			i = end + 1;
		} else if (ch === "/" && text[i + 1] === "/") {
			const nl = text.indexOf("\n", i);
			i = nl < 0 ? text.length : nl;
		} else if (ch === "/" && text[i + 1] === "*") {
			const close = text.indexOf("*/", i + 2);
			i = close < 0 ? text.length : close + 2;
		} else {
			out += ch;
			i += 1;
		}
	}
	return out.replace(/,(\s*[}\]])/g, "$1");
}

/** Server names under `mcp` in one config file; a missing or broken file has none. */
export function mcpNamesIn(path: string): string[] {
	let text: string;
	try {
		text = readFileSync(path, "utf8");
	} catch {
		return [];
	}
	try {
		const parsed: unknown = JSON.parse(stripJsonc(text.replace(/^﻿/, "")));
		const mcp = parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>).mcp : undefined;
		return mcp && typeof mcp === "object" && !Array.isArray(mcp) ? Object.keys(mcp) : [];
	} catch {
		return [];
	}
}

/** Every config file opencode may read for a process started in `cwd`. */
export function opencodeConfigFiles(cwd: string, env: Readonly<Record<string, string | undefined>>, home = homedir()): string[] {
	const globalDir = join(env.XDG_CONFIG_HOME || join(home, ".config"), "opencode");
	const files = GLOBAL_FILES.map((f) => join(globalDir, f));
	if (env.OPENCODE_CONFIG) files.push(resolve(env.OPENCODE_CONFIG));
	if (env.OPENCODE_CONFIG_DIR) files.push(...PROJECT_FILES.map((f) => join(env.OPENCODE_CONFIG_DIR!, f)));
	let dir = resolve(cwd);
	for (;;) {
		files.push(...PROJECT_FILES.map((f) => join(dir, f)), ...PROJECT_FILES.map((f) => join(dir, ".opencode", f)));
		const up = dirname(dir);
		if (up === dir) break;
		dir = up;
	}
	return files;
}

/** Names of the user's own opencode MCP servers, without duplicates. */
export function opencodeUserMcpNames(cwd: string, env: Readonly<Record<string, string | undefined>> = process.env, home = homedir()): string[] {
	return [...new Set(opencodeConfigFiles(cwd, env, home).flatMap(mcpNamesIn))];
}
