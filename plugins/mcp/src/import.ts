// MCP import (settings screen 08): find servers configured in Claude Code, Codex, OpenCode and PI, and copy the
// chosen ones into Bambao's own list so every runtime gets them from one place.
import { join, relative, isAbsolute } from "node:path";
import type { McpImportCandidate, McpServerSpec } from "@bambao/protocol";
import { readClaudeProjects, readClaudeUser, readCodex, readOpenCode, readPi, type FoundServer } from "./import-sources.ts";
import { MASK, NAME_PATTERN, parseSpec, redactSpec } from "./spec.ts";

export interface ImportScanOptions {
	/** User home; injectable for tests. */
	home: string;
	/** PI agent dir (holds mcp.json). */
	agentDir: string;
	/** Codex home; defaults to `<home>/.codex`. */
	codexHome?: string;
	/** Known workspace folders (project `.mcp.json`, `~/.claude.json` project scope). */
	workspaces: readonly string[];
	/** Names already in Bambao's servers.json. */
	existing: ReadonlySet<string>;
}

/** Identifies one candidate across scan and apply. */
export interface ImportKey {
	source: McpImportCandidate["source"];
	sourcePath: string;
	name: string;
}

/** `~`-shortened, forward-slash path for display. */
export function displayPath(path: string, home: string): string {
	const rel = relative(home, path);
	const inside = rel && !rel.startsWith("..") && !isAbsolute(rel);
	return (inside ? `~/${rel}` : path).replace(/\\/g, "/");
}

/** One display line: `command args...` or the URL. */
export function summarize(spec: McpServerSpec): string {
	return spec.type === "http" ? (spec.url ?? "") : [spec.command ?? "", ...(spec.args ?? [])].join(" ").trim();
}

/** Flags whose following argument (or `=value`) is a credential: `--token x`, `--api-key=x`, `-k x`. */
const SECRET_FLAG = /^(--?(?:[\w-]*(?:token|api[-_]?key|secret|password|passwd|pwd|credentials?|auth)|key|k|p))(=.*)?$/i;
/** Well-known credential prefixes: OpenAI/Anthropic `sk-`, GitHub `ghp_`/`github_pat_`, Slack `xox?-`, GitLab, AWS, Google. */
const SECRET_VALUE = /\b(?:sk-[\w-]{6,}|gh[pousr]_\w{10,}|github_pat_\w{10,}|xox[abprse]-[\w-]{6,}|glpat-[\w-]{10,}|AKIA[0-9A-Z]{12,}|AIza[\w-]{20,})/g;

/** One argument with any embedded credential masked. */
function maskArgText(arg: string): string {
	return arg
		.replace(/\b(Bearer|Basic|Token)\s+\S+/gi, (_m, scheme: string) => `${scheme} ${MASK}`)
		.replace(SECRET_VALUE, MASK);
}

/** Masks credentials in a command line: values after secret flags, `Bearer xxx`, and well-known key prefixes. */
export function maskArgs(args: readonly string[] | undefined): string[] | undefined {
	if (!args) return undefined;
	const out: string[] = [];
	let maskNext = false;
	for (const arg of args) {
		if (maskNext) {
			out.push(MASK);
			maskNext = false;
			continue;
		}
		const flag = SECRET_FLAG.exec(arg);
		if (flag) {
			if (flag[2] !== undefined) out.push(`${flag[1]}=${MASK}`);
			else {
				out.push(arg);
				maskNext = true;
			}
			continue;
		}
		if (/^(Bearer|Basic|Token)$/i.test(arg)) {
			out.push(arg);
			maskNext = true;
			continue;
		}
		out.push(maskArgText(arg));
	}
	return out;
}

const MIN_SECRET_SEGMENT = 16;

/** A path segment that reads like a key rather than a word: long, and mixing letters with digits (or very long). */
function looksSecret(segment: string): boolean {
	if (segment.length < MIN_SECRET_SEGMENT) return false;
	const mixed = /[a-z]/i.test(segment) && /\d/.test(segment);
	return mixed || segment.length >= MIN_SECRET_SEGMENT * 2;
}

function maskPath(pathname: string): string {
	return pathname
		.split("/")
		.map((s) => (looksSecret(decodeURIComponent(s)) ? MASK : s))
		.join("/");
}

/** Masks a URL's userinfo, key-like path segments and every query value; an unparsable URL is masked whole. */
export function maskUrl(raw: string | undefined): string | undefined {
	if (raw === undefined) return undefined;
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		return MASK;
	}
	const userinfo = url.username || url.password ? `${MASK}@` : "";
	const query = url.search ? `?${[...url.searchParams.keys()].map((k) => `${encodeURIComponent(k)}=${MASK}`).join("&")}` : "";
	return `${url.protocol}//${userinfo}${url.host}${maskPath(url.pathname)}${query}`;
}

/** What import output may show: env/header values, secret-looking args and URL credentials masked. */
export function redactImportSpec(spec: McpServerSpec): McpServerSpec {
	const base = redactSpec(spec);
	return { ...base, ...(spec.args ? { args: maskArgs(spec.args) } : {}), ...(spec.url !== undefined ? { url: maskUrl(spec.url) } : {}) };
}

function toCandidate(found: FoundServer, opts: ImportScanOptions): McpImportCandidate | undefined {
	if (!NAME_PATTERN.test(found.name)) return undefined;
	let spec: McpServerSpec;
	try {
		spec = parseSpec(found.raw);
	} catch {
		return undefined;
	}
	// The summary is display text: built from the masked spec so it never carries a credential.
	return { source: found.source, sourcePath: displayPath(found.path, opts.home), name: found.name, spec, summary: summarize(redactImportSpec(spec)), exists: opts.existing.has(found.name) };
}

export const keyOf = (c: ImportKey): string => `${c.source}\n${c.sourcePath}\n${c.name}`;

function uniqueWorkspaces(list: readonly string[]): string[] {
	return [...new Set(list.filter((w) => typeof w === "string" && w.trim()))];
}

/** Every importable server, full specs (secrets included). Duplicates within one file keep the first. */
export function scanImports(opts: ImportScanOptions): McpImportCandidate[] {
	const workspaces = uniqueWorkspaces(opts.workspaces);
	const found = [
		...readClaudeUser(opts.home, workspaces),
		...readClaudeProjects(workspaces),
		...readCodex(opts.codexHome ?? join(opts.home, ".codex")),
		...readOpenCode(opts.home),
		...readPi(opts.agentDir),
	];
	const seen = new Set<string>();
	return found.flatMap((f) => {
		const c = toCandidate(f, opts);
		if (!c || seen.has(keyOf(c))) return [];
		seen.add(keyOf(c));
		return [c];
	});
}

/** What the client sees: secret env and header values, secret-looking args and URL credentials masked. */
export function publicCandidates(list: readonly McpImportCandidate[]): McpImportCandidate[] {
	return list.map((c) => {
		const spec = redactImportSpec(c.spec);
		return { ...c, spec, summary: summarize(spec) };
	});
}

/** Validates `importApply` params into keys; throws on malformed input. */
export function parseImportKeys(raw: unknown): ImportKey[] {
	if (!Array.isArray(raw)) throw new Error("items 必须是数组");
	return raw.map((item) => {
		const r = (item ?? {}) as Record<string, unknown>;
		if (typeof r.source !== "string" || typeof r.sourcePath !== "string" || typeof r.name !== "string") throw new Error("导入项格式不正确");
		return { source: r.source as ImportKey["source"], sourcePath: r.sourcePath, name: r.name };
	});
}

/**
 * Picks the requested candidates from a fresh scan. Names that already exist, or that an earlier pick in the
 * same batch took, are skipped so nothing is overwritten.
 */
export function selectImports(fresh: readonly McpImportCandidate[], keys: readonly ImportKey[]): { picked: { name: string; spec: McpServerSpec }[]; skipped: string[] } {
	const wanted = new Set(keys.map(keyOf));
	const chosen = fresh.filter((c) => wanted.has(keyOf(c)));
	const taken = new Set<string>();
	const picked = chosen.filter((c) => {
		if (c.exists || taken.has(c.name)) return false;
		taken.add(c.name);
		return true;
	});
	const skipped = chosen.filter((c) => !picked.includes(c)).map((c) => c.name);
	return { picked: picked.map((c) => ({ name: c.name, spec: c.spec })), skipped };
}
