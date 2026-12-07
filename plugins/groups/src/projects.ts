import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { basename, relative, resolve, sep } from "node:path";
import type { WorkspaceRef } from "@bambao/plugin-sdk";

/** Most characters one project_read call returns. */
export const READ_LIMIT = 20_000;
/** Most directory entries one project_read call lists. */
export const LIST_LIMIT = 200;
/** Directories that are never listed (noise, and nothing a bot should wade through). */
const SKIP_DIRS = new Set([".git", "node_modules", "target", "dist", ".next", ".turbo", "__pycache__", ".venv"]);
/** Files that hold secrets: not readable through a group, whatever the group's access. */
const SECRET = /^(\.env(\..*)?|id_(rsa|dsa|ecdsa|ed25519)|.*\.(pem|key|p12|pfx|keystore)|\.npmrc|\.netrc|credentials(\.json)?|auth\.json)$/i;

const sameDir = (a: string, b: string) => resolve(a).toLowerCase() === resolve(b).toLowerCase();
const inside = (root: string, p: string) => {
	const rel = relative(root, p);
	return rel === "" || (!rel.startsWith("..") && !rel.startsWith(`${sep}`) && !/^[a-zA-Z]:/.test(rel));
};

/** The workspaces a group may use: its allowlist, minus the folders groups use for themselves. */
export function groupProjects(all: readonly WorkspaceRef[], allowed: readonly string[] | undefined, roomsDir: string): WorkspaceRef[] {
	if (!allowed?.length) return [];
	return all.filter((w) => allowed.includes(w.id) && !inside(roomsDir, resolve(w.path)));
}

/** Exactly one project by id, exact name, or an unambiguous part of the name. */
export function pickProject(list: readonly WorkspaceRef[], query: unknown): WorkspaceRef | undefined {
	const q = String(query ?? "").trim();
	if (!q) return undefined;
	const byId = list.find((w) => w.id === q);
	if (byId) return byId;
	const lower = q.toLowerCase();
	const exact = list.filter((w) => w.name.toLowerCase() === lower);
	if (exact.length === 1) return exact[0];
	const part = list.filter((w) => w.name.toLowerCase().includes(lower));
	return part.length === 1 ? part[0] : undefined;
}

export interface ReadParams {
	path?: unknown;
	offset?: unknown;
}

const num = (v: unknown): number => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.floor(Number(v)) : 0);

/**
 * A file's text or a folder's listing inside `root`. The path must stay inside the project (symlinks that lead out are
 * refused), secret files are refused, and the answer is capped with a hint on how to continue.
 */
export async function readInProject(root: string, params: ReadParams): Promise<{ ok: boolean; text: string }> {
	const fail = (text: string) => ({ ok: false, text });
	const base = await realpath(root).catch(() => undefined);
	if (!base) return fail("项目文件夹不存在了。");
	const wanted = String(params.path ?? ".").trim() || ".";
	const target = await realpath(resolve(base, wanted)).catch(() => undefined);
	if (!target) return fail(`找不到 ${wanted}。`);
	if (!inside(base, target)) return fail("只能读项目文件夹里面的内容。");
	const info = await stat(target);
	const shown = relative(base, target).split(sep).join("/") || ".";
	if (info.isDirectory()) {
		const entries = (await readdir(target, { withFileTypes: true })).filter((e) => !(e.isDirectory() && SKIP_DIRS.has(e.name)) && !SECRET.test(e.name));
		entries.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
		const lines = entries.slice(0, LIST_LIMIT).map((e) => (e.isDirectory() ? `${e.name}/` : e.name));
		const more = entries.length > LIST_LIMIT ? `\n（还有 ${entries.length - LIST_LIMIT} 项没列出，请指定更深的目录）` : "";
		return { ok: true, text: `目录 ${shown}（${entries.length} 项）\n${lines.join("\n") || "（空）"}${more}` };
	}
	if (SECRET.test(basename(target))) return fail("这个文件可能含密钥，不能通过群读取。");
	const buf = await readFile(target);
	if (buf.subarray(0, 4000).includes(0)) return fail(`${shown} 是二进制文件（${info.size} 字节），读不了。`);
	const text = buf.toString("utf8");
	const from = Math.min(num(params.offset), text.length);
	const slice = text.slice(from, from + READ_LIMIT);
	const end = from + slice.length;
	const more = end < text.length ? `\n\n（文件共 ${text.length} 字，已读到 ${end}，用 offset=${end} 继续）` : "";
	return { ok: true, text: `文件 ${shown}${from ? `（从第 ${from} 字起）` : ""}\n\n${slice}${more}` };
}

/** What a project task may do: never more than the group allows. */
export function taskAccess(requested: unknown, groupAccess: "readonly" | "edits" | "full"): "readonly" | "edits" {
	return requested === "edits" && groupAccess !== "readonly" ? "edits" : "readonly";
}

export { sameDir };
