// How the launch policy (docs/runtime-parity-impl-plan.md 2.B) reaches Codex: config.toml keys, thread instructions,
// feature toggles for a mode's tool whitelist, the veil base URL for its own login and skill links in its home.
// Every key name here was checked against codex 0.172 (`codex app-server generate-json-schema`, `codex features list`,
// a config/read of a config holding them, and skills/list through a junction).
import { lstat, mkdir, readdir, readlink, symlink, unlink } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import type { ModePolicy } from "@bambao/plugin-sdk";
import { veilBaseUrl, type LaunchPolicy, type VeilUpstream } from "../launch-policy.ts";

/** Switching compaction off: Codex has no switch, so the limit goes far above the window. */
const COMPACTION_OFF_FACTOR = 10;
/** The limit used to switch compaction off while the window is still unknown. */
const COMPACTION_OFF_UNKNOWN_WINDOW = 1_000_000_000;

/** A TOML value, already encoded (`12`, `"text"`, `false`). */
type TomlValue = string;

export interface CodexPolicyKeys {
	/** Top-level keys, placed before everything else. */
	top: Readonly<Record<string, TomlValue>>;
	/** Keys of the `[features]` table. */
	features: Readonly<Record<string, TomlValue>>;
}

const tomlString = (s: string): TomlValue => JSON.stringify(s);

/** `model_auto_compact_token_limit`: a percent of the window, or far above it when compaction is off; unknown when the window is. */
export function compactTokenLimit(autoCompaction: boolean, compactPercent: number, window: number | undefined): number | undefined {
	const known = window !== undefined && window > 0;
	if (!autoCompaction) return known ? Math.floor(window * COMPACTION_OFF_FACTOR) : COMPACTION_OFF_UNKNOWN_WINDOW;
	if (!known) return undefined;
	return Math.max(1, Math.floor((window * compactPercent) / 100));
}

/** Which Codex features each canonical tool name keeps on. Codex cannot turn its file edits off: the gate covers those. */
const FEATURE_TOOLS: readonly { feature: string; tool: string }[] = [
	{ feature: "shell_tool", tool: "bash" },
	{ feature: "unified_exec", tool: "bash" },
	{ feature: "view_image", tool: "read" },
	// Image generation has no canonical name, so any whitelist turns it off.
	{ feature: "image_generation", tool: "" },
];
const WEB_SEARCH_TOOL = "web_search";

/** A mode whitelist as Codex settings: features turned off and `web_search = "disabled"`; nothing without a whitelist. */
export function toolToggles(tools: readonly string[]): CodexPolicyKeys {
	if (!tools.length) return { top: {}, features: {} };
	const features = Object.fromEntries(FEATURE_TOOLS.filter((f) => !tools.includes(f.tool)).map((f) => [f.feature, "false"]));
	const top: Record<string, TomlValue> = tools.includes(WEB_SEARCH_TOOL) ? {} : { web_search: tomlString("disabled") };
	return { top, features };
}

/** The upstream a Codex login talks to, from its auth.json: ChatGPT sign-in or an API key. */
export function veilUpstreamOf(auth: unknown): VeilUpstream {
	if (!auth || typeof auth !== "object") return "openai";
	const record = auth as Record<string, unknown>;
	const mode = record.auth_mode;
	if (mode === "chatgpt" || mode === "chatgptAuthTokens") return "chatgpt-codex";
	if (typeof mode === "string") return "openai";
	const hasKey = typeof record.OPENAI_API_KEY === "string" && record.OPENAI_API_KEY !== "";
	return record.tokens && typeof record.tokens === "object" && !hasKey ? "chatgpt-codex" : "openai";
}

export interface PolicyKeyInput {
	policy: LaunchPolicy | undefined;
	/** Context window of the model, when known. */
	window: number | undefined;
	/** Set for Codex' own login: where its traffic goes, so the veil can route it. Undefined on a Bambao gateway. */
	nativeUpstream: VeilUpstream | undefined;
}

/** Everything the policy puts in config.toml. */
export function policyKeys(input: PolicyKeyInput): CodexPolicyKeys {
	const { policy } = input;
	if (!policy) return { top: {}, features: {} };
	const limit = compactTokenLimit(policy.autoCompaction, policy.compactPercent, input.window);
	const veil = input.nativeUpstream ? veilBaseUrl(policy, input.nativeUpstream) : null;
	const tools = toolToggles(policy.mode?.tools ?? []);
	return {
		top: {
			...(limit !== undefined ? { model_auto_compact_token_limit: String(limit) } : {}),
			...(veil ? { openai_base_url: tomlString(veil) } : {}),
			...tools.top,
		},
		features: tools.features,
	};
}

// ---------- TOML placement ----------

const HEADER = /^\s*\[\[?\s*([^\]]+?)\s*\]\]?\s*(#.*)?$/;
const KEY = /^\s*("(?:[^"\\]|\\.)*"|'[^']*'|[A-Za-z0-9_\-.]+(?:\s*\.\s*(?:"(?:[^"\\]|\\.)*"|'[^']*'|[A-Za-z0-9_\-]+))*)\s*=\s*(.*)$/;

/** One key part without its quotes; a basic string JSON cannot read stays as written. */
function unquote(part: string): string {
	if (part.startsWith("'")) return part.slice(1, -1);
	if (!part.startsWith('"')) return part;
	try {
		return String(JSON.parse(part));
	} catch {
		return part.slice(1, -1);
	}
}

/** A key as written (bare, quoted or dotted) in its plain dotted form. */
function plainKey(raw: string): string {
	const parts = raw.match(/"(?:[^"\\]|\\.)*"|'[^']*'|[^.\s]+/g) ?? [];
	return parts.map(unquote).join(".");
}

/**
 * A line with its strings and trailing comment taken out, so only structural brackets remain to be counted:
 * basic strings (with escaped quotes) and literal strings become empty, a `#` outside them ends the line.
 */
export function bracketText(line: string): string {
	return line.replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, '""').replace(/#.*$/, "");
}

/** How many lines a value that starts on this line spans (multi-line strings and arrays). */
function valueSpan(lines: readonly string[], start: number, value: string): number {
	const delimiter = value.startsWith('"""') ? '"""' : value.startsWith("'''") ? "'''" : undefined;
	if (delimiter) {
		if (value.indexOf(delimiter, 3) >= 0) return 1;
		const end = lines.findIndex((line, i) => i > start && line.includes(delimiter));
		return end < 0 ? lines.length - start : end - start + 1;
	}
	if (!value.startsWith("[")) return 1;
	let depth = 0;
	for (let i = start; i < lines.length; i++) {
		const text = bracketText(i === start ? value : (lines[i] ?? ""));
		depth += (text.match(/\[/g) ?? []).length - (text.match(/\]/g) ?? []).length;
		if (depth <= 0) return i - start + 1;
	}
	return lines.length - start;
}

interface Line {
	text: string;
	/** Table the line belongs to ("" at the top). */
	table: string;
	/** The line is a `[table]` header. */
	header?: true;
	/** Plain dotted key when the line starts a key/value pair. */
	key?: string;
	/** Line index of the key this line continues (multi-line values). */
	owner: number;
}

function classify(lines: readonly string[]): Line[] {
	const out: Line[] = [];
	let table = "";
	let i = 0;
	while (i < lines.length) {
		const text = lines[i] ?? "";
		const header = HEADER.exec(text);
		if (header) {
			table = plainKey(header[1] ?? "");
			out.push({ text, table, header: true, owner: i });
			i++;
			continue;
		}
		const pair = KEY.exec(text);
		if (!pair || text.trimStart().startsWith("#")) {
			out.push({ text, table, owner: i });
			i++;
			continue;
		}
		const span = valueSpan(lines, i, (pair[2] ?? "").trim());
		const key = plainKey(pair[1] ?? "");
		for (let j = 0; j < span; j++) out.push({ text: lines[i + j] ?? "", table, ...(j === 0 ? { key } : {}), owner: i });
		i += span;
	}
	return out;
}

const keyLines = (keys: Readonly<Record<string, TomlValue>>, prefix = ""): string[] => Object.entries(keys).map(([k, v]) => `${prefix}${k} = ${v}`);

/**
 * Puts the policy keys in a Codex config: top-level keys first, ahead of the user's own config, and the feature toggles
 * in the user's `[features]` table when there is one (TOML forbids defining it twice), else as dotted top-level keys.
 * The user's own values for those keys are removed. Pure.
 */
export function withPolicyKeys(userToml: string, keys: CodexPolicyKeys): string {
	const featureNames = Object.keys(keys.features);
	if (!Object.keys(keys.top).length && !featureNames.length) return userToml;
	const lines = classify(userToml.split("\n"));
	const isFeatureHeader = (l: Line): boolean => l.header === true && l.table === "features";
	const hasFeatureTable = lines.some(isFeatureHeader);
	const isOurs = (l: Line): boolean => {
		if (l.key === undefined) return false;
		const full = l.table ? `${l.table}.${l.key}` : l.key;
		return (l.table === "" && Object.hasOwn(keys.top, l.key)) ||featureNames.some((f) => full === `features.${f}`);
	};
	const dropped = new Set(lines.filter(isOurs).map((l) => l.owner));
	const kept = lines.filter((l) => !dropped.has(l.owner));
	const body = kept.flatMap((l) => (hasFeatureTable && isFeatureHeader(l) ? [l.text, ...keyLines(keys.features)] : [l.text]));
	const head = [...keyLines(keys.top), ...(hasFeatureTable ? [] : keyLines(keys.features, "features."))];
	return [...head, ...body].join("\n");
}

// ---------- instructions ----------

export interface ThreadInstructions {
	developerInstructions: string | null;
	/** Set only when a mode replaces Codex' own base prompt. */
	baseInstructions?: string;
}

/**
 * The thread's instructions for a mode: "append" goes ahead of Bambao's context in the developer instructions,
 * "replace" and "strict" become the base instructions ("strict" also leaves Bambao's static context out).
 */
export function threadInstructions(mode: ModePolicy | null | undefined, staticContext: string, peerText: string): ThreadInstructions {
	const join2 = (...parts: string[]): string | null => parts.filter(Boolean).join("\n\n") || null;
	const prompt = mode?.prompt.trim() ?? "";
	if (!mode || !prompt) return { developerInstructions: join2(staticContext, peerText) };
	if (mode.compose === "append") return { developerInstructions: join2(prompt, staticContext, peerText) };
	const developerInstructions = mode.compose === "strict" ? join2(peerText) : join2(staticContext, peerText);
	return { developerInstructions, baseInstructions: prompt };
}

// ---------- skills ----------

const LINK_TYPE = process.platform === "win32" ? "junction" : "dir";

async function linkTarget(path: string): Promise<string | undefined> {
	try {
		const stat = await lstat(path);
		return stat.isSymbolicLink() ? resolve(await readlink(path)) : undefined;
	} catch {
		return undefined;
	}
}

/**
 * Links each skill folder into `<home>/skills/<name>` (junctions on Windows) and removes links that are no longer wanted.
 * Real folders there (Codex' own `.system` skills) are never touched; a name taken by one is skipped.
 */
export async function syncSkillLinks(home: string, skillDirs: readonly string[]): Promise<void> {
	const root = join(home, "skills");
	await mkdir(root, { recursive: true });
	const wanted = new Map(skillDirs.map((dir) => [basename(dir.replace(/[\\/]+$/, "")), resolve(dir)]));
	for (const name of await readdir(root)) {
		const path = join(root, name);
		const target = await linkTarget(path);
		if (target !== undefined && wanted.get(name) !== target) await unlink(path).catch(() => undefined);
	}
	for (const [name, target] of wanted) {
		const path = join(root, name);
		if ((await linkTarget(path)) === target) continue;
		await symlink(target, path, LINK_TYPE).catch(() => undefined);
	}
}
