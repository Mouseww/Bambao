// Plugin market: the bundle format and the static analysis run on it. Pure (no Node imports) so the app, its web UI and
// Bambao-Center run the very same checks. Center keeps a verbatim copy in apps/api/src/modules/plugins/analysis.ts:
// change both together.
//
// The analysis tells reviewers and users what a plugin does. It is not a security boundary: plugins run with the app's
// own rights, and human review is what lets a version into the market.

export const PLUGIN_BUNDLE_FORMAT = "bambao-plugin";
export const PLUGIN_CATEGORIES = ["tools", "panels", "integrations", "writing", "dev", "productivity", "other"] as const;
export type PluginCategory = (typeof PLUGIN_CATEGORIES)[number];

/** What a plugin may do once installed, in the order the install dialog lists them. */
export const PLUGIN_CAPABILITIES = ["tools", "commands", "panels", "context", "hooks", "files", "process", "network", "system"] as const;
export type PluginCapability = (typeof PLUGIN_CAPABILITIES)[number];
/** The ones worth a second look: shown in amber on cards and in dialogs. */
export const SENSITIVE_CAPABILITIES: readonly PluginCapability[] = ["hooks", "files", "process", "network", "system"];

/** Names the built-in plugins use, which no market plugin may take. */
export const RESERVED_PLUGIN_NAMES: readonly string[] = [
	"bambao", "builtin", "team", "assistant", "automations", "browser", "choice", "computer-use", "connectors", "flows", "folder", "git", "groups",
	"knowledge-lancedb", "logs", "mcp", "media", "memory", "modes", "packages", "pet", "sessions", "skills", "ssh", "studio", "subagents", "suggestions",
	"terminal", "todos", "veil", "voice", "workbench",
];

export interface PluginPermissions {
	capabilities: PluginCapability[];
	/** Hosts the plugin talks to; `*` when it builds addresses at run time. */
	hosts: string[];
}

export interface PluginManifest {
	name: string;
	version: string;
	displayName: string;
	description: string;
	category: PluginCategory;
	/** One emoji, or a small PNG / JPEG / WebP data URL. */
	icon?: string;
	license?: string;
	homepage?: string;
	minAppVersion?: string;
	permissions: PluginPermissions;
}

export interface PluginBundleFile {
	path: string;
	content: string;
}

export interface PluginBundle {
	format: typeof PLUGIN_BUNDLE_FORMAT;
	formatVersion: 1;
	manifest: PluginManifest;
	files: PluginBundleFile[];
}

export interface PluginFinding {
	/** `block` keeps a version out of the market; `warn` lets it in but marks it for reviewers and users. */
	level: "block" | "warn";
	rule: PluginRule;
	file?: string;
	line?: number;
	/** The capability, host, module or pattern the rule is about. */
	detail?: string;
}

export type PluginRule =
	| "undeclaredCapability"
	| "undeclaredHost"
	| "secret"
	| "dynamicImport"
	| "dynamicCode"
	| "unknownModule"
	| "nativeAccess"
	| "readsEnv"
	| "sensitivePath"
	| "obfuscated"
	| "dynamicCommand"
	| "downloadAndRun";

export interface PluginAnalysis {
	capabilities: PluginCapability[];
	hosts: string[];
	/** Talks to the network but no address is written in the code. */
	anyHost: boolean;
	registers: { tools: string[]; commands: string[]; panels: number; context: boolean; hooks: string[] };
	findings: PluginFinding[];
	files: number;
	bytes: number;
}

export const PLUGIN_LIMITS = { files: 40, fileBytes: 400_000, totalBytes: 1_000_000, iconBytes: 64 * 1024, description: 300, displayName: 40 } as const;

const NAME_RE = /^[a-z0-9][a-z0-9-_.]{0,63}$/;
const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;

// ---------- versions ----------

/** Negative when `a` is older than `b`. Prereleases come before their release. Invalid versions sort first. */
export function compareVersions(a: string, b: string): number {
	const pa = SEMVER_RE.exec(a);
	const pb = SEMVER_RE.exec(b);
	if (!pa || !pb) return pa ? 1 : pb ? -1 : 0;
	for (let i = 1; i <= 3; i++) {
		const d = Number(pa[i]) - Number(pb[i]);
		if (d) return d;
	}
	if (pa[4] === pb[4]) return 0;
	if (!pa[4]) return 1;
	if (!pb[4]) return -1;
	return pa[4] < pb[4] ? -1 : 1;
}

export const isVersion = (v: string): boolean => SEMVER_RE.test(v);

// ---------- format ----------

const byteLength = (s: string): number => {
	let n = 0;
	for (let i = 0; i < s.length; i++) {
		const c = s.charCodeAt(i);
		if (c < 0x80) n += 1;
		else if (c < 0x800) n += 2;
		else if (c >= 0xd800 && c <= 0xdbff) {
			n += 4;
			i++;
		} else n += 3;
	}
	return n;
};

function pathProblem(path: string): boolean {
	if (!path || path.includes("\\") || path.includes("\0") || path.startsWith("/") || /^[A-Za-z]:/.test(path)) return true;
	const parts = path.split("/");
	return parts.some((s) => s === "" || s === "." || s === ".." || s === "node_modules" || s.startsWith(".git"));
}

/** Everything wrong with a bundle's shape, as short English reasons. Empty when it is well-formed. */
export function bundleProblems(input: unknown): string[] {
	const out: string[] = [];
	const b = input as Partial<PluginBundle> | null;
	if (!b || typeof b !== "object") return ["not an object"];
	if (b.format !== PLUGIN_BUNDLE_FORMAT || b.formatVersion !== 1) out.push("unknown format");
	const m = b.manifest as Partial<PluginManifest> | undefined;
	if (!m || typeof m !== "object") return [...out, "manifest missing"];
	if (typeof m.name !== "string" || !NAME_RE.test(m.name) || m.name.endsWith(".")) out.push("name: lowercase letters, digits, - _ . and at most 64 characters");
	if (typeof m.version !== "string" || !SEMVER_RE.test(m.version)) out.push("version: use x.y.z");
	if (typeof m.displayName !== "string" || !m.displayName.trim() || m.displayName.length > PLUGIN_LIMITS.displayName) out.push(`displayName: 1 to ${PLUGIN_LIMITS.displayName} characters`);
	if (typeof m.description !== "string" || m.description.length > PLUGIN_LIMITS.description) out.push(`description: at most ${PLUGIN_LIMITS.description} characters`);
	if (!PLUGIN_CATEGORIES.includes(m.category as PluginCategory)) out.push("category: unknown");
	if (m.icon !== undefined && (typeof m.icon !== "string" || (m.icon.startsWith("data:") ? m.icon.length > PLUGIN_LIMITS.iconBytes * 1.4 : m.icon.length > 16))) out.push("icon: an emoji or a small image");
	if (m.license !== undefined && (typeof m.license !== "string" || m.license.length > 40)) out.push("license: at most 40 characters");
	if (m.homepage !== undefined && (typeof m.homepage !== "string" || !/^https:\/\/\S{1,300}$/.test(m.homepage))) out.push("homepage: an https address");
	if (m.minAppVersion !== undefined && (typeof m.minAppVersion !== "string" || !SEMVER_RE.test(m.minAppVersion))) out.push("minAppVersion: use x.y.z");
	const p = m.permissions as Partial<PluginPermissions> | undefined;
	if (!p || !Array.isArray(p.capabilities) || !Array.isArray(p.hosts) || p.capabilities.some((c) => !PLUGIN_CAPABILITIES.includes(c)) || p.hosts.some((h) => typeof h !== "string" || h.length > 253)) out.push("permissions: capabilities and hosts");
	if (!Array.isArray(b.files) || !b.files.length) return [...out, "files missing"];
	if (b.files.length > PLUGIN_LIMITS.files) out.push(`files: at most ${PLUGIN_LIMITS.files}`);
	const seen = new Set<string>();
	let total = 0;
	for (const f of b.files) {
		if (!f || typeof f.path !== "string" || typeof f.content !== "string") {
			out.push("files: path and content");
			continue;
		}
		if (pathProblem(f.path)) out.push(`files: bad path ${f.path}`);
		if (f.path === "package.json") out.push("files: package.json is written by the app");
		if (seen.has(f.path)) out.push(`files: duplicate ${f.path}`);
		seen.add(f.path);
		const n = byteLength(f.content);
		if (n > PLUGIN_LIMITS.fileBytes) out.push(`files: ${f.path} is too large`);
		total += n;
	}
	if (total > PLUGIN_LIMITS.totalBytes) out.push("files: more than 1 MB in total");
	if (!seen.has("index.js")) out.push("files: index.js missing");
	return out;
}

function sortKeys(v: unknown): unknown {
	if (Array.isArray(v)) return v.map(sortKeys);
	if (v && typeof v === "object") {
		const o = v as Record<string, unknown>;
		return Object.fromEntries(
			Object.keys(o)
				.filter((k) => o[k] !== undefined)
				.sort()
				.map((k) => [k, sortKeys(o[k])]),
		);
	}
	return v;
}

/** The exact text the SHA-256 of a bundle is taken over: keys sorted, files in path order, nothing else. */
export function canonicalBundle(b: PluginBundle): string {
	const files = [...b.files].sort((x, y) => (x.path < y.path ? -1 : x.path > y.path ? 1 : 0)).map((f) => ({ content: f.content, path: f.path }));
	return JSON.stringify({ files, format: b.format, formatVersion: b.formatVersion, manifest: sortKeys(b.manifest) });
}

// ---------- analysis ----------

const MODULE_CAPABILITY: Record<string, PluginCapability> = {
	fs: "files",
	"fs/promises": "files",
	child_process: "process",
	http: "network",
	https: "network",
	http2: "network",
	net: "network",
	tls: "network",
	dgram: "network",
	dns: "network",
	"dns/promises": "network",
	os: "system",
	worker_threads: "system",
	vm: "system",
	module: "system",
	cluster: "system",
	v8: "system",
	inspector: "system",
};

/** Node built-ins with no capability of their own. */
const PLAIN_BUILTINS = new Set([
	"path", "path/posix", "path/win32", "url", "util", "util/types", "events", "crypto", "stream", "stream/promises", "stream/web", "buffer", "zlib",
	"string_decoder", "querystring", "timers", "timers/promises", "assert", "assert/strict", "readline", "readline/promises", "perf_hooks",
	"async_hooks", "diagnostics_channel", "punycode", "process", "console", "test",
]);

const SECRETS: [string, RegExp][] = [
	["API key (sk-)", /\bsk-[A-Za-z0-9_-]{16,}/],
	["Bearer token", /\bBearer\s+[A-Za-z0-9._~+/-]{20,}/],
	["AWS access key", /\bAKIA[0-9A-Z]{16}\b/],
	["GitHub token", /\bgh[pousr]_[A-Za-z0-9]{30,}/],
	["Slack token", /\bxox[abpr]-[A-Za-z0-9-]{10,}/],
	["Google API key", /\bAIza[0-9A-Za-z_-]{35}\b/],
	["private key", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
];

const SENSITIVE_PATHS = /(["'`/\\])(\.ssh|id_rsa|id_ed25519|\.env|\.bambao|\.pi[/\\]agent|\.claude|\.codex|\.aws|\.npmrc|\.git-credentials)\b/;

/** Code without its comments, same length and line breaks, so match offsets still give the right line. */
function stripComments(src: string): string {
	let out = "";
	let i = 0;
	let quote: string | null = null;
	while (i < src.length) {
		const c = src[i]!;
		const n = src[i + 1];
		if (quote) {
			out += c;
			if (c === "\\") {
				out += n ?? "";
				i += 2;
				continue;
			}
			if (c === quote) quote = null;
			i++;
			continue;
		}
		if (c === '"' || c === "'" || c === "`") {
			quote = c;
			out += c;
			i++;
			continue;
		}
		if (c === "/" && n === "/") {
			while (i < src.length && src[i] !== "\n") {
				out += " ";
				i++;
			}
			continue;
		}
		if (c === "/" && n === "*") {
			const end = src.indexOf("*/", i + 2);
			const stop = end < 0 ? src.length : end + 2;
			for (; i < stop; i++) out += src[i] === "\n" ? "\n" : " ";
			continue;
		}
		out += c;
		i++;
	}
	return out;
}

const lineAt = (src: string, index: number): number => {
	let n = 1;
	for (let i = 0; i < index && i < src.length; i++) if (src.charCodeAt(i) === 10) n++;
	return n;
};

const uniq = <T>(xs: T[]): T[] => [...new Set(xs)];

/**
 * What the code of a bundle does. With a manifest, also checks the code against what its author declared: a capability
 * or host in the code but not declared blocks the version.
 */
export function analyzePlugin(files: readonly PluginBundleFile[], declared?: PluginPermissions): PluginAnalysis {
	const caps = new Set<PluginCapability>();
	const hosts: string[] = [];
	const findings: PluginFinding[] = [];
	const registers = { tools: [] as string[], commands: [] as string[], panels: 0, context: false, hooks: [] as string[] };
	let bytes = 0;
	const add = (f: PluginFinding) => {
		if (!findings.some((x) => x.rule === f.rule && x.file === f.file && x.line === f.line && x.detail === f.detail)) findings.push(f);
	};

	for (const file of files) {
		bytes += byteLength(file.content);
		if (!/\.(m?js|cjs)$/.test(file.path)) continue;
		const raw = file.content;
		const src = stripComments(raw);
		const at = (index: number) => ({ file: file.path, line: lineAt(src, index) });
		const each = (re: RegExp, fn: (m: RegExpExecArray) => void) => {
			const g = new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}g`);
			for (let m = g.exec(src); m; m = g.exec(src)) fn(m);
		};

		// Modules: static and dynamic imports, re-exports and require.
		const useModule = (spec: string, index: number) => {
			if (spec.startsWith("./") || spec.startsWith("../")) return;
			const name = spec.replace(/^node:/, "");
			const cap = MODULE_CAPABILITY[name];
			if (cap) caps.add(cap);
			else if (!PLAIN_BUILTINS.has(name)) add({ level: "block", rule: "unknownModule", detail: spec, ...at(index) });
		};
		each(/\b(?:import|export)\s+(?:[\w*{}\s,$]+\s+from\s+)?["']([^"']+)["']/, (m) => useModule(m[1]!, m.index));
		each(/\b(?:import|require)\s*\(\s*(["'`])([^"'`$]+)\1\s*\)/, (m) => useModule(m[2]!, m.index));
		each(/\b(import|require)\s*\(\s*(?!["'`][^"'`$]*["'`]\s*\))/, (m) => add({ level: "block", rule: "dynamicImport", detail: m[1], ...at(m.index) }));

		// Network without a module.
		each(/(?<![\w.$])(fetch|WebSocket|EventSource)\s*\(|\bnew\s+(WebSocket|EventSource)\b/, () => caps.add("network"));
		each(/(["'`])(?:https?|wss?):\/\/([a-z0-9.-]+\.[a-z]{2,}|localhost|\d{1,3}(?:\.\d{1,3}){3})(?::\d+)?/i, (m) => hosts.push(m[2]!.toLowerCase()));

		// Code built at run time and native access.
		each(/(?<![\w.$])eval\s*\(|\bnew\s+Function\s*\(|(?<![\w.$])Function\s*\(\s*["'`]/, (m) => add({ level: "block", rule: "dynamicCode", detail: m[0].replace(/\s*\($/, ""), ...at(m.index) }));
		each(/\bprocess\s*\.\s*(binding|dlopen|_linkedBinding)\b/, (m) => add({ level: "block", rule: "nativeAccess", detail: `process.${m[1]}`, ...at(m.index) }));

		// Registrations.
		each(/\.tools\s*\.\s*register\s*\(/, (m) => {
			caps.add("tools");
			const name = /\bname\s*:\s*["'`]([\w.-]+)["'`]/.exec(src.slice(m.index, m.index + 600));
			if (name) registers.tools.push(name[1]!);
		});
		each(/\bregisterCommand\s*\(\s*["'`]([^"'`]+)["'`]/, (m) => {
			caps.add("commands");
			registers.commands.push(m[1]!);
		});
		each(/\.\s*(panel|route)\s*\(/, (m) => {
			caps.add("panels");
			if (m[1] === "panel") registers.panels++;
		});
		each(/\.context\s*\.\s*provide\s*\(/, () => {
			caps.add("context");
			registers.context = true;
		});
		if (/\.extension\s*\(/.test(src)) {
			each(/\.on\s*\(\s*["'`](\w+)["'`]/, (m) => {
				caps.add("hooks");
				registers.hooks.push(m[1]!);
			});
		}

		// Things worth a look.
		each(/\bprocess\s*\.\s*env\b/, (m) => add({ level: "warn", rule: "readsEnv", ...at(m.index) }));
		each(SENSITIVE_PATHS, (m) => add({ level: "warn", rule: "sensitivePath", detail: m[2], ...at(m.index) }));
		each(/\b(?:exec|execSync|spawn|spawnSync|execFile|execFileSync)\s*\(\s*(?:`[^`]*\$\{|[A-Za-z_$][\w$.]*\s*[,)+]|["'][^"']*["']\s*\+)/, (m) => add({ level: "warn", rule: "dynamicCommand", ...at(m.index) }));
		each(/\bshell\s*:\s*true\b/, (m) => add({ level: "warn", rule: "dynamicCommand", detail: "shell: true", ...at(m.index) }));
		each(/\b(?:curl|wget)\b[^\n|]*\|\s*(?:sudo\s+)?(?:ba|z)?sh\b/, (m) => add({ level: "warn", rule: "downloadAndRun", ...at(m.index) }));
		// Secrets and blobs are looked for in the raw text: a key in a comment is still a leaked key.
		for (const [label, re] of SECRETS) {
			const m = re.exec(raw);
			if (m) add({ level: "block", rule: "secret", detail: label, file: file.path, line: lineAt(raw, m.index) });
		}
		const lines = raw.split("\n");
		const long = lines.findIndex((l) => l.length > 1000);
		if (long >= 0) add({ level: "warn", rule: "obfuscated", detail: "long line", file: file.path, line: long + 1 });
		const blob = /[A-Za-z0-9+/]{240,}={0,2}|\b[0-9a-fA-F]{240,}\b/.exec(raw);
		if (blob) add({ level: "warn", rule: "obfuscated", detail: "encoded blob", file: file.path, line: lineAt(raw, blob.index) });
	}

	const capabilities = PLUGIN_CAPABILITIES.filter((c) => caps.has(c));
	const hostList = uniq(hosts).sort();
	const anyHost = caps.has("network") && hostList.length === 0;
	if (declared) {
		for (const c of capabilities) if (!declared.capabilities.includes(c)) add({ level: "block", rule: "undeclaredCapability", detail: c });
		if (!declared.hosts.includes("*")) {
			for (const h of hostList) if (!declared.hosts.includes(h)) add({ level: "block", rule: "undeclaredHost", detail: h });
			if (anyHost) add({ level: "block", rule: "undeclaredHost", detail: "*" });
		}
	}
	findings.sort((a, b) => (a.level === b.level ? 0 : a.level === "block" ? -1 : 1) || (a.file ?? "").localeCompare(b.file ?? "") || (a.line ?? 0) - (b.line ?? 0));
	return { capabilities, hosts: hostList, anyHost, registers: { ...registers, tools: uniq(registers.tools), commands: uniq(registers.commands), hooks: uniq(registers.hooks) }, findings, files: files.length, bytes };
}

/** The permissions to declare for what the analysis found: what the publish dialog fills in for the author. */
export function permissionsOf(a: PluginAnalysis): PluginPermissions {
	return { capabilities: [...a.capabilities], hosts: a.anyHost ? ["*"] : [...a.hosts] };
}

/** What a new version asks for that the installed one did not: the update dialog shows only these. */
export function permissionDiff(before: PluginPermissions, after: PluginPermissions): PluginPermissions {
	return {
		capabilities: after.capabilities.filter((c) => !before.capabilities.includes(c)),
		hosts: before.hosts.includes("*") ? [] : after.hosts.filter((h) => !before.hosts.includes(h)),
	};
}

/** Whether the analysis of the code and the permissions recorded for it agree exactly (a client re-checks the server). */
export function samePermissions(a: PluginPermissions, b: PluginPermissions): boolean {
	const eq = (x: string[], y: string[]) => x.length === y.length && [...x].sort().every((v, i) => v === [...y].sort()[i]);
	return eq(a.capabilities, b.capabilities) && eq(a.hosts, b.hosts);
}

export const blocking = (a: PluginAnalysis): PluginFinding[] => a.findings.filter((f) => f.level === "block");
