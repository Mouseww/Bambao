import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

/** On Windows a scanner or sync tool can hold the target briefly: renaming over it fails with EPERM/EBUSY/EACCES. */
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

let counter = 0;

/** Write a text file by writing a temp file next to it and renaming, so a crash never leaves half a file. */
export async function writeFileAtomic(path: string, text: string | Uint8Array): Promise<void> {
	await mkdir(dirname(path), { recursive: true });
	const tmp = `${path}.${process.pid}.${counter++}.tmp`;
	await writeFile(tmp, text);
	await renameWithRetry(tmp, path);
}

export async function writeJsonAtomic(path: string, value: unknown): Promise<void> {
	await writeFileAtomic(path, JSON.stringify(value, null, 2));
}

/** Read JSON; a missing file gives the fallback, a damaged one throws an error naming the file. */
export async function readJson<T>(path: string, fallback: () => T): Promise<T> {
	let text: string;
	try {
		text = await readFile(path, "utf8");
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "ENOENT") return fallback();
		throw err;
	}
	try {
		return JSON.parse(text) as T;
	} catch {
		throw new Error(`文件已损坏，无法解析：${path}`);
	}
}
