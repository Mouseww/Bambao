import { spawn } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { AppError } from "@bambao/protocol";

// Clones a repository into a folder so it can become a workspace. Only network transports are accepted: a local path,
// `file://` or git's `ext::` helper would let a client make the server read or run something it should not.

const CLONE_TIMEOUT_MS = 10 * 60_000;
const SCHEME_URL = /^(?:https?|ssh|git):\/\/[^\s/][^\s]*$/i;
const SCP_URL = /^[\w.-]+@[\w.-]+:[^\s]+$/;

/** Returns the trimmed URL, or throws when it is not a plain https / ssh / git address. */
export function checkCloneUrl(raw: string): string {
	const url = (raw ?? "").trim();
	if (!url || url.startsWith("-") || !(SCHEME_URL.test(url) || SCP_URL.test(url))) throw new AppError("cloneUrlInvalid", { url: url.slice(0, 120) });
	return url;
}

/** The folder name git itself would pick: the last path segment without `.git`. */
export function repoNameOf(url: string): string {
	const tail = url.replace(/[\\/]+$/, "").split(/[\\/:]/).pop() ?? "";
	return tail.replace(/\.git$/i, "");
}

/** Passwords and tokens embedded in an address must not end up in an error message. */
function redact(text: string): string {
	return text.replace(/\/\/[^/@\s]+@/g, "//***@");
}

function runClone(cwd: string, url: string, folder: string): Promise<{ code: number; stderr: string }> {
	return new Promise((done, reject) => {
		const child = spawn("git", ["-c", "protocol.ext.allow=never", "-c", "protocol.file.allow=never", "clone", "--", url, folder], {
			cwd,
			windowsHide: true,
			env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never", GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND ?? "ssh -o BatchMode=yes", LC_ALL: "C" },
		});
		let stderr = "";
		const timer = setTimeout(() => child.kill(), CLONE_TIMEOUT_MS);
		child.stderr.on("data", (d: Buffer) => (stderr += d.toString("utf8")));
		child.on("error", (err) => {
			clearTimeout(timer);
			reject(new AppError("cloneFailed", { error: (err as NodeJS.ErrnoException).code === "ENOENT" ? "git not found" : err.message }));
		});
		child.on("close", (code) => {
			clearTimeout(timer);
			done({ code: code ?? 1, stderr });
		});
	});
}

/**
 * Clones `rawUrl` into a new folder under `parent` (which must already exist) and returns the new folder's path.
 * A folder this call created is removed again when the clone fails, so a retry does not hit "already exists".
 */
export async function cloneRepo(rawUrl: string, parent: string, rawName?: string): Promise<string> {
	const url = checkCloneUrl(rawUrl);
	const name = rawName?.trim() || repoNameOf(url);
	if (!name) throw new AppError("folderNameEmpty");
	if (/[\\/]/.test(name) || name === "." || name === ".." || name.startsWith("-")) throw new AppError("folderNameInvalid", { name });
	const target = join(parent, name);
	if (existsSync(target)) throw new AppError("folderExists", { name });
	try {
		const r = await runClone(parent, url, name);
		if (r.code !== 0) {
			const msg = redact(r.stderr).trim().split("\n").slice(-4).join(" ").slice(0, 400);
			throw new AppError("cloneFailed", { error: msg || "git clone failed" });
		}
		return target;
	} catch (err) {
		rmSync(target, { recursive: true, force: true });
		throw err;
	}
}
