import type { FileScopeValue } from "../FileDownloadButton.tsx";
import { groupsApi } from "./api.ts";

/** The group folder's file list, shared by every message on screen and refreshed after a few seconds. */
const TTL_MS = 5000;
const cache = new Map<string, { at: number; files: Promise<Set<string>> }>();
const scopes = new Map<string, FileScopeValue>();

const norm = (p: string) => p.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "").toLowerCase();

function filesOf(groupId: string): Promise<Set<string>> {
	const hit = cache.get(groupId);
	if (hit && Date.now() - hit.at < TTL_MS) return hit.files;
	const files = groupsApi.files(groupId).then((r) => new Set((r?.files ?? []).map((f) => norm(f.path))));
	cache.set(groupId, { at: Date.now(), files });
	return files;
}

/** File names in group messages resolve against the group folder: relative (`第一章.md`) or absolute inside it. */
export function groupFileScope(groupId: string, dir: string): FileScopeValue {
	const key = `${groupId}\n${dir}`;
	let scope = scopes.get(key);
	if (!scope) {
		const base = norm(dir);
		scope = {
			cwd: dir,
			exists: async (path) => {
				let p = norm(path);
				if (base && p.startsWith(`${base}/`)) p = p.slice(base.length + 1);
				return (await filesOf(groupId)).has(p);
			},
		};
		scopes.set(key, scope);
	}
	return scope;
}
