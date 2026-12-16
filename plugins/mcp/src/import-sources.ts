// Readers for the MCP server lists other tools keep on this machine. Each returns raw entries in a shape
// `parseSpec` accepts; a missing or malformed file yields nothing so one broken config never hides the others.
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parse as parseToml } from "smol-toml";
import type { McpImportCandidate } from "@bambao/protocol";

export type ImportSource = McpImportCandidate["source"];

/** One server as found on disk, before validation. `raw` is in Bambao's spec shape. */
export interface FoundServer {
	source: ImportSource;
	/** Absolute path of the file it came from. */
	path: string;
	name: string;
	raw: Record<string, unknown>;
}

type Json = Record<string, unknown>;

const isObject = (v: unknown): v is Json => !!v && typeof v === "object" && !Array.isArray(v);

function readText(path: string): string | undefined {
	try {
		return readFileSync(path, "utf8");
	} catch {
		return undefined;
	}
}

/** Drops `//` and block comments and trailing commas outside strings (OpenCode's opencode.jsonc). */
export function stripJsonc(text: string): string {
	let out = "";
	let i = 0;
	while (i < text.length) {
		const ch = text[i];
		if (ch === '"') {
			const end = stringEnd(text, i);
			out += text.slice(i, end);
			i = end;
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

function stringEnd(text: string, start: number): number {
	let i = start + 1;
	while (i < text.length && text[i] !== '"') i += text[i] === "\\" ? 2 : 1;
	return Math.min(i + 1, text.length);
}

function readJson(path: string, jsonc = false): Json | undefined {
	const text = readText(path);
	if (text === undefined) return undefined;
	try {
		const parsed: unknown = JSON.parse(jsonc ? stripJsonc(text) : text.replace(/^﻿/, ""));
		return isObject(parsed) ? parsed : undefined;
	} catch {
		return undefined;
	}
}

function stringArray(v: unknown): string[] | undefined {
	return Array.isArray(v) && v.every((x) => typeof x === "string") ? (v as string[]) : undefined;
}

/** Claude Code / PI / `.mcp.json` entry: `{ command, args, env }` or `{ type: "http" | "sse", url, headers }`. */
export function fromClaudeEntry(entry: unknown): Json | undefined {
	if (!isObject(entry)) return undefined;
	if (typeof entry.url === "string") return { type: "http", url: entry.url, headers: entry.headers };
	if (typeof entry.command !== "string") return undefined;
	return { type: "stdio", command: entry.command, args: stringArray(entry.args), env: entry.env, cwd: entry.cwd };
}

function serversOf(block: unknown, source: ImportSource, path: string, convert: (entry: unknown) => Json | undefined): FoundServer[] {
	if (!isObject(block)) return [];
	return Object.entries(block).flatMap(([name, entry]) => {
		const raw = convert(entry);
		return raw ? [{ source, path, name, raw }] : [];
	});
}

/** Compare workspace paths the way Claude Code keys `projects` (forward slashes; case-insensitive on Windows). */
export function samePath(a: string, b: string): boolean {
	const norm = (p: string) => {
		const s = resolve(p).replace(/\\/g, "/").replace(/\/+$/, "");
		return process.platform === "win32" ? s.toLowerCase() : s;
	};
	return norm(a) === norm(b);
}

/** `~/.claude.json`: user-scope `mcpServers`, then `projects[<workspace>].mcpServers` for known workspaces. */
export function readClaudeUser(home: string, workspaces: readonly string[]): FoundServer[] {
	const path = join(home, ".claude.json");
	const json = readJson(path);
	if (!json) return [];
	const projects = isObject(json.projects) ? json.projects : {};
	const scoped = Object.entries(projects)
		.filter(([key]) => workspaces.some((w) => samePath(key, w)))
		.flatMap(([, project]) => serversOf(isObject(project) ? project.mcpServers : undefined, "claude-code", path, fromClaudeEntry));
	return [...serversOf(json.mcpServers, "claude-code", path, fromClaudeEntry), ...scoped];
}

/** `<workspace>/.mcp.json` (Claude Code project scope). */
export function readClaudeProjects(workspaces: readonly string[]): FoundServer[] {
	return workspaces.flatMap((dir) => {
		const path = join(dir, ".mcp.json");
		return serversOf(readJson(path)?.mcpServers, "claude-project", path, fromClaudeEntry);
	});
}

function envHeaders(entry: Json): Record<string, string> {
	const fromEnv = isObject(entry.env_http_headers)
		? Object.fromEntries(Object.entries(entry.env_http_headers).filter(([, v]) => typeof v === "string").map(([k, v]) => [k, `\${${v as string}}`]))
		: {};
	const bearer: Record<string, string> = typeof entry.bearer_token_env_var === "string" ? { Authorization: `Bearer \${${entry.bearer_token_env_var}}` } : {};
	return { ...fromEnv, ...bearer };
}

/** Codex `[mcp_servers.<name>]`: stdio `command`/`args`/`env`/`cwd`, or streamable HTTP `url` with headers. */
export function fromCodexEntry(entry: unknown): Json | undefined {
	if (!isObject(entry)) return undefined;
	const timeout = typeof entry.tool_timeout_sec === "number" ? entry.tool_timeout_sec : undefined;
	const enabled = entry.enabled !== false;
	if (typeof entry.url === "string") {
		const headers = { ...(isObject(entry.http_headers) ? entry.http_headers : {}), ...envHeaders(entry) };
		return { type: "http", url: entry.url, headers: Object.keys(headers).length ? headers : undefined, timeout, enabled };
	}
	if (typeof entry.command !== "string") return undefined;
	return { type: "stdio", command: entry.command, args: stringArray(entry.args), env: entry.env, cwd: entry.cwd, timeout, enabled };
}

/** `~/.codex/config.toml` (or `$CODEX_HOME/config.toml`). */
export function readCodex(codexHome: string): FoundServer[] {
	const path = join(codexHome, "config.toml");
	const text = readText(path);
	if (text === undefined) return [];
	try {
		return serversOf(parseToml(text.replace(/^﻿/, "")).mcp_servers, "codex", path, fromCodexEntry);
	} catch {
		return [];
	}
}

/** OpenCode `mcp.<name>`: `{ type: "local", command: [cmd, ...args], environment }` or `{ type: "remote", url, headers }`. */
export function fromOpenCodeEntry(entry: unknown): Json | undefined {
	if (!isObject(entry)) return undefined;
	const enabled = entry.enabled !== false;
	if (entry.type === "remote" && typeof entry.url === "string") return { type: "http", url: entry.url, headers: entry.headers, enabled };
	const command = stringArray(entry.command);
	if (entry.type !== "local" || !command?.length) return undefined;
	return { type: "stdio", command: command[0], args: command.slice(1), env: entry.environment, enabled };
}

/** `~/.config/opencode/opencode.json` and `opencode.jsonc`. */
export function readOpenCode(home: string): FoundServer[] {
	const dir = join(home, ".config", "opencode");
	return ["opencode.json", "opencode.jsonc"].flatMap((file) => {
		const path = join(dir, file);
		return serversOf(readJson(path, true)?.mcp, "opencode", path, fromOpenCodeEntry);
	});
}

/** PI entries are Claude-shaped plus Bambao's own optional fields. */
function fromPiEntry(entry: unknown): Json | undefined {
	const base = fromClaudeEntry(entry);
	if (!base || !isObject(entry)) return undefined;
	return { ...base, description: entry.description, exposure: entry.exposure, timeout: entry.timeout, enabled: entry.enabled !== false };
}

/** PI's `<agentDir>/mcp.json`. */
export function readPi(agentDir: string): FoundServer[] {
	const path = join(agentDir, "mcp.json");
	return serversOf(readJson(path)?.mcpServers, "pi", path, fromPiEntry);
}
