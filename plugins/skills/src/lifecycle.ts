// What happens to a skill after it is installed: where it came from, whether the user edited it, the trash, the backups
// taken before an update, and the update itself. All on plain folders; nothing here talks to the network.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { cp, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { dirname, join, posix, sep } from "node:path";
import type { SkillFileChange, SkillOrigin, SkillTrashItem, SkillUpdatePreview } from "@bambao/protocol";
import { compactDiff, diffLines } from "./diff.ts";
import type { SourceFile } from "./install.ts";

export const TRASH_DAYS = 30;
export const MAX_BACKUPS = 3;
const MAX_HASH_FILES = 400;
const MAX_DIFF_BYTES = 64 * 1024;

export interface SkillMeta {
	origin?: SkillOrigin;
	/** sha256 of every file as installed (relative path with `/`), the baseline for "did the user edit this". */
	hashes?: Record<string, string>;
}
export type MetaMap = Record<string, SkillMeta>;

const sha = (data: Buffer | string) => createHash("sha256").update(data).digest("hex");

/** Every file under `dir`, as `posix path -> sha256`. */
export function hashDir(dir: string): Record<string, string> {
	const out: Record<string, string> = {};
	const walk = (rel: string) => {
		for (const e of readdirSync(join(dir, rel), { withFileTypes: true })) {
			if (Object.keys(out).length >= MAX_HASH_FILES) return;
			const next = rel ? `${rel}/${e.name}` : e.name;
			if (e.isDirectory()) {
				if (e.name !== ".git" && e.name !== "node_modules") walk(next);
			} else if (e.isFile()) out[next] = sha(readFileSync(join(dir, next)));
		}
	};
	if (existsSync(dir)) walk("");
	return out;
}

export function hashFiles(files: readonly SourceFile[]): Record<string, string> {
	return Object.fromEntries(files.map((f) => [f.path, sha(f.data)]));
}

/** True when the folder no longer matches what was installed. Skills with no record are never "modified". */
export function isModified(dir: string, meta: SkillMeta | undefined): boolean {
	if (!meta?.hashes) return false;
	const now = hashDir(dir);
	const base = meta.hashes;
	const keys = new Set([...Object.keys(now), ...Object.keys(base)]);
	for (const k of keys) if (now[k] !== base[k]) return true;
	return false;
}

// ---- trash ---------------------------------------------------------------------------------------------------------

interface TrashMeta {
	name: string;
	description: string;
	deletedAt: number;
	meta?: SkillMeta;
}

/** Moves a skill folder into the trash and returns the entry's id. */
export async function moveToTrash(trashDir: string, skillDir: string, name: string, description: string, meta: SkillMeta | undefined): Promise<string> {
	const id = `${name}.${Date.now()}`;
	const entry = join(trashDir, id);
	await mkdir(entry, { recursive: true });
	await rename(skillDir, join(entry, "skill")).catch(async () => {
		await cp(skillDir, join(entry, "skill"), { recursive: true });
		await rm(skillDir, { recursive: true, force: true });
	});
	const info: TrashMeta = { name, description, deletedAt: Date.now(), meta };
	await writeFile(join(entry, "trash.json"), JSON.stringify(info), "utf8");
	return id;
}

async function readTrash(trashDir: string, id: string): Promise<TrashMeta | undefined> {
	try {
		return JSON.parse(await readFile(join(trashDir, id, "trash.json"), "utf8")) as TrashMeta;
	} catch {
		return undefined;
	}
}

export async function listTrash(trashDir: string): Promise<SkillTrashItem[]> {
	if (!existsSync(trashDir)) return [];
	const items: SkillTrashItem[] = [];
	for (const id of await readdir(trashDir)) {
		const t = await readTrash(trashDir, id);
		if (t) items.push({ id, name: t.name, description: t.description, deletedAt: t.deletedAt });
	}
	return items.sort((a, b) => b.deletedAt - a.deletedAt);
}

/** Puts a trashed skill back. Throws when the name is taken again. Returns the restored name and its record. */
export async function restoreFromTrash(trashDir: string, id: string, library: string): Promise<{ name: string; meta?: SkillMeta }> {
	const t = await readTrash(trashDir, id);
	if (!t) throw new Error("回收站里没有这个技能");
	const target = join(library, t.name);
	if (existsSync(target)) throw new Error(`技能库里已有同名技能：${t.name}`);
	await rename(join(trashDir, id, "skill"), target);
	await rm(join(trashDir, id), { recursive: true, force: true });
	return { name: t.name, meta: t.meta };
}

export async function purgeTrash(trashDir: string, id?: string, olderThanDays?: number): Promise<number> {
	let n = 0;
	for (const item of await listTrash(trashDir)) {
		if (id !== undefined && item.id !== id) continue;
		if (olderThanDays !== undefined && Date.now() - item.deletedAt < olderThanDays * 86_400_000) continue;
		await rm(join(trashDir, item.id), { recursive: true, force: true });
		n++;
	}
	return n;
}

// ---- backups -------------------------------------------------------------------------------------------------------

const backupRoot = (backups: string, name: string) => join(backups, name);

export async function listBackups(backups: string, name: string): Promise<string[]> {
	const root = backupRoot(backups, name);
	if (!existsSync(root)) return [];
	return (await readdir(root)).sort().reverse();
}

/** Copies the current folder aside and keeps only the newest few copies. */
export async function backupSkill(backups: string, name: string, skillDir: string): Promise<string> {
	const stamp = String(Date.now());
	await cp(skillDir, join(backupRoot(backups, name), stamp), { recursive: true });
	for (const old of (await listBackups(backups, name)).slice(MAX_BACKUPS)) await rm(join(backupRoot(backups, name), old), { recursive: true, force: true });
	return stamp;
}

/** Replaces the skill folder with its newest backup (the folder as it is now is backed up first, so this can be undone). */
export async function restoreBackup(backups: string, name: string, skillDir: string): Promise<boolean> {
	const [latest] = await listBackups(backups, name);
	if (!latest) return false;
	const from = join(backupRoot(backups, name), latest);
	const staging = `${skillDir}.restoring`;
	await rm(staging, { recursive: true, force: true });
	await cp(from, staging, { recursive: true });
	await backupSkill(backups, name, skillDir);
	await rm(from, { recursive: true, force: true });
	await rm(skillDir, { recursive: true, force: true });
	await rename(staging, skillDir);
	return true;
}

// ---- update --------------------------------------------------------------------------------------------------------

/** Remote files arrive as `<folder>/<rel>`; this strips the folder so they line up with the local skill folder. */
export function stripRoot(files: readonly SourceFile[]): SourceFile[] {
	return files.map((f) => ({ path: f.path.split("/").slice(1).join("/"), data: f.data }));
}

const isText = (data: Buffer) => data.length < MAX_DIFF_BYTES && !data.subarray(0, 4096).includes(0);

/** What would change if the skill were updated to `remote`. `base` is the install-time baseline. */
export function planUpdate(skillDir: string, base: Record<string, string> | undefined, remote: readonly SourceFile[]): Pick<SkillUpdatePreview, "changes" | "conflicts" | "hasUpdate"> {
	const local = hashDir(skillDir);
	const remoteHash = hashFiles(remote);
	const changes: SkillFileChange[] = [];
	const read = (rel: string) => readFileSync(join(skillDir, ...rel.split("/")));
	for (const f of remote) {
		const mine = local[f.path];
		if (mine === remoteHash[f.path]) continue;
		const localEdit = mine !== undefined && base !== undefined && mine !== base[f.path];
		const change: SkillFileChange = { path: f.path, kind: mine === undefined ? "added" : "changed", localEdit };
		if (isText(f.data) && (mine === undefined || isText(read(f.path)))) {
			const lines = diffLines(mine === undefined ? "" : read(f.path).toString("utf8"), f.data.toString("utf8"));
			if (lines) change.diff = compactDiff(lines);
		}
		changes.push(change);
	}
	for (const rel of Object.keys(local)) {
		if (remoteHash[rel] !== undefined) continue;
		changes.push({ path: rel, kind: "removed", localEdit: base !== undefined && local[rel] !== base[rel] });
	}
	// An update exists when the remote differs from what was installed, not merely from what the user has now.
	const remoteChanged = !base || Object.keys({ ...base, ...remoteHash }).some((k) => base[k] !== remoteHash[k]);
	return { changes, conflicts: changes.some((c) => c.localEdit), hasUpdate: remoteChanged && changes.length > 0 };
}

/** Writes `remote` over the skill folder. With `keepLocal`, files the user edited are left alone. */
export async function applyUpdate(skillDir: string, base: Record<string, string> | undefined, remote: readonly SourceFile[], keepLocal: boolean): Promise<void> {
	const local = hashDir(skillDir);
	const remoteHash = hashFiles(remote);
	const edited = (rel: string) => keepLocal && local[rel] !== undefined && base !== undefined && local[rel] !== base[rel];
	for (const f of remote) {
		if (edited(f.path)) continue;
		const target = join(skillDir, ...f.path.split("/"));
		await mkdir(dirname(target), { recursive: true });
		await writeFile(target, f.data);
	}
	for (const rel of Object.keys(local)) {
		if (remoteHash[rel] !== undefined || edited(rel)) continue;
		await rm(join(skillDir, ...rel.split("/")), { force: true });
	}
}

/** Reads every file under a folder (for importing a skill from another agent's directory). */
export function readFolder(dir: string, rootName: string, maxFiles = 300, maxBytes = 30 * 1024 * 1024): SourceFile[] {
	const out: SourceFile[] = [];
	let bytes = 0;
	const walk = (rel: string) => {
		for (const e of readdirSync(join(dir, rel), { withFileTypes: true })) {
			const next = rel ? `${rel}/${e.name}` : e.name;
			if (e.isDirectory()) {
				if (e.name !== ".git" && e.name !== "node_modules") walk(next);
				continue;
			}
			if (!e.isFile()) continue;
			const full = join(dir, ...next.split("/"));
			bytes += statSync(full).size;
			if (out.length >= maxFiles || bytes > maxBytes) throw new Error("技能文件过多或过大，无法导入");
			out.push({ path: posix.join(rootName, next), data: readFileSync(full) });
		}
	};
	walk("");
	return out;
}

export const toPosix = (p: string) => p.split(sep).join("/");
