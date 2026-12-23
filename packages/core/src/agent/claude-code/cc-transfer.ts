// Claude Code keeps a transcript under a folder named after the working directory and resumes it from there, so putting a
// chat into another directory means writing the transcript (and its sidecar folder) under that directory's name.
import { existsSync, realpathSync } from "node:fs";
import { cp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

/** The longest folder name the CLI uses as it is; longer paths are cut and given a hash (same rule as the SDK). */
const MAX_DIR_NAME = 200;

const configDir = (): string => process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude");

/** Name of the folder under `projects/` that holds the transcripts of chats started in `cwd`. */
export function projectDirName(cwd: string): string {
	const name = cwd.replace(/[^a-zA-Z0-9]/g, "-");
	if (name.length <= MAX_DIR_NAME) return name;
	let hash = 0;
	for (let i = 0; i < cwd.length; i++) hash = ((hash << 5) - hash + cwd.charCodeAt(i)) | 0;
	return `${name.slice(0, MAX_DIR_NAME)}-${Math.abs(hash).toString(36)}`;
}

export async function findTranscriptDir(nativeId: string, cwd: string): Promise<string | undefined> {
	const projects = join(configDir(), "projects");
	const has = (name: string): boolean => existsSync(join(projects, name, `${nativeId}.jsonl`));
	const expected = projectDirName(cwd);
	if (has(expected)) return join(projects, expected);
	const other = (await readdir(projects).catch(() => [] as string[])).find(has);
	return other ? join(projects, other) : undefined;
}

/** Every entry says where it was written; resume and the session list read the folder from there. */
function retarget(line: string, cwd: string, sessionId: string): string {
	let entry: Record<string, unknown>;
	try {
		entry = JSON.parse(line) as Record<string, unknown>;
	} catch {
		return line;
	}
	if (!entry || typeof entry !== "object") return line;
	return JSON.stringify({
		...entry,
		...(typeof entry.cwd === "string" ? { cwd } : {}),
		...(typeof entry.relocatedCwd === "string" ? { relocatedCwd: cwd } : {}),
		...(typeof entry.sessionId === "string" ? { sessionId } : {}),
	});
}

/**
 * Puts the transcript of `nativeId` under `toCwd` as `newId`; with the same id it is a move and the old files go.
 * Returns false when there is no transcript yet (nothing was sent in the chat).
 */
export async function transferTranscript(opts: { nativeId: string; fromCwd: string; toCwd: string; newId: string }): Promise<boolean> {
	const { nativeId, fromCwd, toCwd, newId } = opts;
	const from = await findTranscriptDir(nativeId, fromCwd);
	if (!from) return false;
	// As the CLI names it: links resolved, Windows short names left as they are (which the native realpath would expand).
	const cwd = realpathSync(toCwd).normalize("NFC");
	const to = join(configDir(), "projects", projectDirName(cwd));
	const source = join(from, `${nativeId}.jsonl`);
	const target = join(to, `${newId}.jsonl`);
	const lines = (await readFile(source, "utf8")).split("\n");
	await mkdir(to, { recursive: true });
	await writeFile(target, lines.map((l) => (l ? retarget(l, cwd, newId) : l)).join("\n"));
	// Ignoring case: on Windows and macOS two spellings can be one folder, and removing "the old file" would remove the chat.
	const inPlace = newId === nativeId && from.toLowerCase() === to.toLowerCase();
	const sidecar = join(from, nativeId);
	if (!inPlace && existsSync(sidecar)) await cp(sidecar, join(to, newId), { recursive: true });
	if (newId === nativeId && !inPlace) {
		await rm(source, { force: true });
		await rm(sidecar, { recursive: true, force: true });
	}
	return true;
}
