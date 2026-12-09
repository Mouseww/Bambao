import type { GitChangedFile } from "@bambao/protocol";

/** Git state drawn on the file tree: a letter per changed file, a dot on every folder that holds one. */
export interface FolderMarks {
	files: Map<string, string>;
	dirs: Set<string>;
}

const fold = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();

/** `abs` relative to `root` with forward slashes (the way git lists paths), or null when it is not inside it. */
export function relativeTo(root: string, abs: string): string | null {
	const r = fold(root);
	const a = abs.replace(/\\/g, "/");
	const lower = fold(abs);
	if (lower === r) return "";
	if (!lower.startsWith(`${r}/`)) return null;
	return a.slice(r.length + 1);
}

/** `p` with forward slashes. */
export const slash = (p: string): string => p.replace(/\\/g, "/");

/** The last segment of a path in either slash style. */
export const baseName = (p: string): string => slash(p).split("/").pop() ?? p;

/** `rel` under `root`, written with forward slashes (Windows accepts them too). */
export const joinPath = (root: string, rel: string): string => `${slash(root).replace(/\/+$/, "")}/${rel}`;

export function buildMarks(changed: readonly GitChangedFile[]): FolderMarks {
	const files = new Map<string, string>();
	const dirs = new Set<string>();
	for (const f of changed) {
		files.set(f.path, f.status);
		const parts = f.path.split("/");
		for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join("/"));
	}
	return { files, dirs };
}
