import { mkdir, readdir, rename, rm } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { readJson, writeJsonAtomic } from "./fsx.ts";

export const WORK_SCHEMA = 1;

export type WorkKind = "novel" | "comic" | "video";

export interface WorkMeta {
	schemaVersion: number;
	/** Folder name under works/. */
	name: string;
	title: string;
	genre: string;
	description: string;
	kinds: WorkKind[];
	createdAt: number;
	updatedAt: number;
}

const BAD_CHARS = /[\\/:*?"<>|\u0000-\u001f]/g;
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

/** A folder name that is safe on every OS and cannot climb out of works/. Throws when nothing usable is left. */
export function sanitizeName(raw: unknown): string {
	if (typeof raw !== "string") throw new Error("作品名不能为空");
	let name = raw.replace(BAD_CHARS, " ").replace(/\s+/g, " ").trim();
	name = name.replace(/^\.+/, "").replace(/[. ]+$/, "").trim();
	if (name.length > 80) name = name.slice(0, 80).trim();
	if (!name || RESERVED.test(name)) throw new Error("作品名不能为空，也不能是系统保留名");
	return name;
}

export function worksRoot(workspace: string): string {
	return join(workspace, "works");
}

/** Absolute folder of a work; refuses a name that resolves outside works/. */
export function workDir(workspace: string, name: string): string {
	const root = resolve(worksRoot(workspace));
	const dir = resolve(root, sanitizeName(name));
	if (!dir.startsWith(root + sep)) throw new Error("作品路径不合法");
	return dir;
}

const META = "work.json";

export async function listWorks(workspace: string): Promise<WorkMeta[]> {
	let entries: string[];
	try {
		entries = (await readdir(worksRoot(workspace), { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name);
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
		throw err;
	}
	const out: WorkMeta[] = [];
	for (const name of entries) {
		try {
			const meta = await readJson<WorkMeta | null>(join(worksRoot(workspace), name, META), () => null);
			if (meta) out.push({ ...meta, name });
		} catch {
			// A damaged work.json must not hide the other works; getWork reports it.
		}
	}
	return out.sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function getWork(workspace: string, name: string): Promise<WorkMeta> {
	const meta = await readJson<WorkMeta | null>(join(workDir(workspace, name), META), () => null);
	if (!meta) throw new Error("作品不存在");
	return { ...meta, name: sanitizeName(name) };
}

export async function createWork(workspace: string, input: { title: unknown; genre?: unknown; description?: unknown; kinds?: unknown }): Promise<WorkMeta> {
	const name = sanitizeName(input.title);
	const dir = workDir(workspace, name);
	try {
		await readdir(dir);
		throw new Error("已有同名作品");
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
	}
	const kinds = (Array.isArray(input.kinds) ? input.kinds : ["novel"]).filter((k): k is WorkKind => k === "novel" || k === "comic" || k === "video");
	const now = Date.now();
	const meta: WorkMeta = {
		schemaVersion: WORK_SCHEMA,
		name,
		title: String(input.title).trim().slice(0, 80),
		genre: typeof input.genre === "string" ? input.genre.trim().slice(0, 40) : "",
		description: typeof input.description === "string" ? input.description.trim().slice(0, 2000) : "",
		kinds: kinds.length ? [...new Set(kinds)] : ["novel"],
		createdAt: now,
		updatedAt: now,
	};
	await mkdir(dir, { recursive: true });
	await writeJsonAtomic(join(dir, META), meta);
	return meta;
}

export async function updateWork(workspace: string, name: string, patch: Partial<Pick<WorkMeta, "title" | "genre" | "description" | "kinds">>): Promise<WorkMeta> {
	const meta = await getWork(workspace, name);
	const next: WorkMeta = { ...meta, updatedAt: Date.now() };
	if (typeof patch.title === "string" && patch.title.trim()) next.title = patch.title.trim().slice(0, 80);
	if (typeof patch.genre === "string") next.genre = patch.genre.trim().slice(0, 40);
	if (typeof patch.description === "string") next.description = patch.description.trim().slice(0, 2000);
	if (Array.isArray(patch.kinds)) next.kinds = [...new Set(patch.kinds.filter((k) => k === "novel" || k === "comic" || k === "video"))];
	await writeJsonAtomic(join(workDir(workspace, name), META), next);
	return next;
}

/** Rename the folder and the title together. */
export async function renameWork(workspace: string, name: string, newTitle: unknown): Promise<WorkMeta> {
	const meta = await getWork(workspace, name);
	const newName = sanitizeName(newTitle);
	if (newName !== meta.name) {
		const target = workDir(workspace, newName);
		try {
			await readdir(target);
			throw new Error("已有同名作品");
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
		}
		await rename(workDir(workspace, meta.name), target);
	}
	const next: WorkMeta = { ...meta, name: newName, title: String(newTitle).trim().slice(0, 80), updatedAt: Date.now() };
	await writeJsonAtomic(join(workDir(workspace, newName), META), next);
	return next;
}

export async function deleteWork(workspace: string, name: string): Promise<void> {
	const dir = workDir(workspace, name);
	await getWork(workspace, name);
	await rm(dir, { recursive: true, force: true });
}

/** Bump updatedAt after any module writes into the work. */
export async function touchWork(workspace: string, name: string): Promise<void> {
	const meta = await getWork(workspace, name);
	await writeJsonAtomic(join(workDir(workspace, name), META), { ...meta, updatedAt: Date.now() });
}
