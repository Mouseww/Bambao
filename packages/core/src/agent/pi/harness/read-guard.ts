// Read before edit, enforced: an edit may only touch a file the model has seen in its current state.
// PI's edit tool matches text fuzzily but never checks that the model read the file, or that it has not changed since.
import { stat } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";

interface Seen {
	mtimeMs: number;
	size: number;
}

/** What `stat` reports, or undefined when the file does not exist (or cannot be read). */
export type StatFn = (path: string) => Promise<Seen | undefined>;

const statFile: StatFn = async (path) => {
	try {
		const s = await stat(path);
		return s.isFile() ? { mtimeMs: s.mtimeMs, size: s.size } : undefined;
	} catch {
		return undefined;
	}
};

export class ReadGuard {
	private readonly seen = new Map<string, Seen>();
	private readonly statOf: StatFn;
	private readonly platform: NodeJS.Platform;

	constructor(statOf: StatFn = statFile, platform: NodeJS.Platform = process.platform) {
		this.statOf = statOf;
		this.platform = platform;
	}

	private key(path: string, cwd: string): string {
		const abs = resolve(isAbsolute(path) ? path : resolve(cwd, path));
		return this.platform === "win32" ? abs.toLowerCase() : abs;
	}

	/** After a successful read, edit or write: the file as it is now counts as known. */
	async remember(path: string, cwd: string): Promise<void> {
		if (!path) return;
		const now = await this.statOf(resolve(cwd, path));
		if (now) this.seen.set(this.key(path, cwd), now);
	}

	/** A refusal for an edit or write the model is not in a position to make, or undefined to let it run. */
	async check(toolName: string, path: string, cwd: string): Promise<string | undefined> {
		if ((toolName !== "edit" && toolName !== "write") || !path) return undefined;
		const now = await this.statOf(resolve(cwd, path));
		// A new file needs no reading; an edit of a missing file fails in the tool with its own message.
		if (!now) return undefined;
		const known = this.seen.get(this.key(path, cwd));
		if (!known) {
			return toolName === "edit"
				? `Blocked: you have not read ${path} in this session. Read it with the read tool first, then retry the edit.`
				: `Blocked: ${path} already exists and you have not read it in this session. Read it with the read tool first; then edit it, or write it again if replacing it whole is really intended.`;
		}
		if (known.mtimeMs !== now.mtimeMs || known.size !== now.size) {
			return `Blocked: ${path} changed since you last read it (by the user or another process). Read it again before changing it.`;
		}
		return undefined;
	}
}
