import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";

const MAX_FILES = 400;
const MAX_DEPTH = 4;
const SKIP = new Set(["node_modules", ".git"]);
/** At most this many changed files are listed on a message. */
export const MAX_LISTED = 8;

/** path (relative, forward slashes) -> "mtime:size" of the files under `dir`, a bounded look: deep or huge folders are cut off. */
export async function snapshotDir(dir: string): Promise<Record<string, string>> {
	const out: Record<string, string> = {};
	const walk = async (rel: string, depth: number): Promise<void> => {
		if (depth > MAX_DEPTH || Object.keys(out).length >= MAX_FILES) return;
		let names: string[];
		try {
			names = await readdir(join(dir, rel));
		} catch {
			return;
		}
		for (const name of names.sort()) {
			if (SKIP.has(name) || name.startsWith(".")) continue;
			if (Object.keys(out).length >= MAX_FILES) return;
			const path = rel ? `${rel}/${name}` : name;
			const info = await stat(join(dir, path)).catch(() => undefined);
			if (!info) continue;
			if (info.isDirectory()) await walk(path, depth + 1);
			else out[path] = `${Math.round(info.mtimeMs)}:${info.size}`;
		}
	};
	await walk("", 0);
	return out;
}

/** Files that are new or different in `after`, in path order. */
export function changedFiles(before: Readonly<Record<string, string>>, after: Readonly<Record<string, string>>): string[] {
	return Object.keys(after)
		.filter((p) => before[p] !== after[p])
		.sort();
}
