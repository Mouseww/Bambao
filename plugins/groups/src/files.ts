import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";

const MAX_FILES = 400;
const MAX_DEPTH = 4;
const SKIP = new Set(["node_modules", ".git"]);
/** At most this many changed files are listed on a message. */
export const MAX_LISTED = 8;

export interface FileInfo {
	/** Relative to the group folder, forward slashes. */
	path: string;
	size: number;
	mtime: number;
}

/** The files under `dir`, a bounded look: deep or huge folders are cut off, hidden names and dependency folders skipped. */
export async function listFiles(dir: string): Promise<FileInfo[]> {
	const out: FileInfo[] = [];
	const walk = async (rel: string, depth: number): Promise<void> => {
		if (depth > MAX_DEPTH || out.length >= MAX_FILES) return;
		let names: string[];
		try {
			names = await readdir(join(dir, rel));
		} catch {
			return;
		}
		for (const name of names.sort()) {
			if (SKIP.has(name) || name.startsWith(".")) continue;
			if (out.length >= MAX_FILES) return;
			const path = rel ? `${rel}/${name}` : name;
			const info = await stat(join(dir, path)).catch(() => undefined);
			if (!info) continue;
			if (info.isDirectory()) await walk(path, depth + 1);
			else out.push({ path, size: info.size, mtime: Math.round(info.mtimeMs) });
		}
	};
	await walk("", 0);
	return out;
}

/** path -> "mtime:size" of the files under `dir`, to tell later which ones a turn changed. */
export async function snapshotDir(dir: string): Promise<Record<string, string>> {
	return Object.fromEntries((await listFiles(dir)).map((f) => [f.path, `${f.mtime}:${f.size}`]));
}

/** Newest first; files a member reported changing carry that member, the latest report winning. */
export function filesWithAuthors(files: readonly FileInfo[], messages: readonly { files?: string[]; from: { kind: string; botId?: string } }[]): (FileInfo & { by?: string })[] {
	const by = new Map<string, string>();
	for (const m of messages) if (m.from.kind === "bot" && m.from.botId) for (const f of m.files ?? []) by.set(f, m.from.botId);
	return [...files].sort((a, b) => b.mtime - a.mtime).map((f) => (by.has(f.path) ? { ...f, by: by.get(f.path) } : f));
}

/** Files that are new or different in `after`, in path order. */
export function changedFiles(before: Readonly<Record<string, string>>, after: Readonly<Record<string, string>>): string[] {
	return Object.keys(after)
		.filter((p) => before[p] !== after[p])
		.sort();
}
