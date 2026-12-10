import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

export interface JsonStore<T> {
	read(): Promise<T>;
	/** Read-modify-write under the store's lock, so concurrent updates never lose writes. */
	update(fn: (current: T) => T | Promise<T>): Promise<T>;
}

/**
 * A small JSON file with atomic, serialised writes, written owner-only. Reads always hit the disk
 * so the TUI and the server can share one file.
 */
/** On Windows a virus scanner or sync tool can hold the target for a moment: renaming over it fails with EPERM/EBUSY/EACCES. */
async function renameWithRetry(from: string, to: string): Promise<void> {
	for (let attempt = 0; ; attempt++) {
		try {
			await rename(from, to);
			return;
		} catch (err) {
			const code = (err as NodeJS.ErrnoException).code;
			if (attempt >= 6 || (code !== "EPERM" && code !== "EBUSY" && code !== "EACCES")) throw err;
			await new Promise((r) => setTimeout(r, 30 * 2 ** attempt));
		}
	}
}

export function createJsonStore<T>(path: string, fallback: () => T): JsonStore<T> {
	let lock: Promise<unknown> = Promise.resolve();

	const read = async (): Promise<T> => {
		try {
			return JSON.parse(await readFile(path, "utf8")) as T;
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code === "ENOENT") return fallback();
			// A crash or power loss mid-write can leave a file of zero bytes or truncated text. Keep it aside
			// for inspection and start from the fallback, rather than failing the plugin on every start.
			if (err instanceof SyntaxError) {
				try {
					await rename(path, `${path}.corrupt-${Date.now()}`);
				} catch {
					// could not move it; the next write replaces it anyway
				}
				return fallback();
			}
			throw err;
		}
	};

	const update = (fn: (current: T) => T | Promise<T>): Promise<T> => {
		const run = async () => {
			const next = await fn(await read());
			await mkdir(dirname(path), { recursive: true });
			const tmp = `${path}.${process.pid}.tmp`;
			await writeFile(tmp, JSON.stringify(next, null, 2), { mode: 0o600 });
			await renameWithRetry(tmp, path);
			return next;
		};
		const result = lock.then(run, run);
		lock = result.catch(() => {});
		return result;
	};

	return { read, update };
}
