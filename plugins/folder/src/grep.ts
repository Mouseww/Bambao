import { readdir, readFile, stat } from "node:fs/promises";
import { join, relative, sep } from "node:path";

export interface GrepHit {
	/** Path relative to the searched root, with forward slashes. */
	path: string;
	line: number;
	/** The matching line, trimmed and clipped. */
	text: string;
}

/** Heavy or generated folders are never searched. */
const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", "out", ".next", ".turbo", ".cache", "target", "__pycache__", ".venv", "venv", ".idea", ".vscode"]);
const MAX_FILE_BYTES = 1024 * 1024;
const MAX_FILES = 5000;
const MAX_LINE = 200;

/** Matching lines of one file, or none when it is too big, binary or unreadable. */
async function grepFile(full: string, root: string, needle: string, limit: number): Promise<GrepHit[]> {
	const info = await stat(full).catch(() => undefined);
	if (!info || info.size > MAX_FILE_BYTES) return [];
	const buf = await readFile(full).catch(() => undefined);
	if (!buf || buf.includes(0)) return [];
	const rel = relative(root, full).split(sep).join("/");
	const hits: GrepHit[] = [];
	const lines = buf.toString("utf8").split(/\r?\n/);
	for (let i = 0; i < lines.length && hits.length < limit; i++) {
		const line = lines[i] as string;
		if (line.toLowerCase().includes(needle)) hits.push({ path: rel, line: i + 1, text: line.trim().slice(0, MAX_LINE) });
	}
	return hits;
}

/** Files are read a few at a time: one by one is far too slow on a big repo (and on Windows, where every open is slow). */
const PARALLEL = 24;

/** Case-insensitive plain-text search of the text files under `root`, in a stable (breadth-first, name) order. */
export async function grepFiles(root: string, query: string, options: { limit?: number } = {}): Promise<GrepHit[]> {
	const needle = query.trim().toLowerCase();
	if (!needle) return [];
	const limit = options.limit ?? 50;
	const hits: GrepHit[] = [];
	const queue = [root];
	let scanned = 0;
	while (queue.length && hits.length < limit && scanned < MAX_FILES) {
		const dir = queue.shift() as string;
		const dirents = (await readdir(dir, { withFileTypes: true }).catch(() => [])).sort((a, b) => a.name.localeCompare(b.name));
		const files: string[] = [];
		for (const d of dirents) {
			const full = join(dir, d.name);
			if (d.isDirectory()) {
				if (!SKIP_DIRS.has(d.name)) queue.push(full);
			} else if (d.isFile()) files.push(full);
		}
		for (let i = 0; i < files.length && hits.length < limit && scanned < MAX_FILES; i += PARALLEL) {
			const batch = files.slice(i, i + PARALLEL);
			scanned += batch.length;
			// Promise.all keeps the batch in name order, so the result order does not depend on which read finished first.
			for (const found of await Promise.all(batch.map((f) => grepFile(f, root, needle, limit)))) hits.push(...found);
		}
	}
	return hits.slice(0, limit);
}
