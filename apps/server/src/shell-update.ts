import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createInterface } from "node:readline";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ServerUpdateView } from "@bambao/protocol";

/** A reply from the desktop app that hosts this server (`UPDATE {json}` on stdin). */
interface ShellReply {
	state: "available" | "uptodate" | "error" | "installing";
	version?: string;
	notes?: string | null;
	error?: string;
	received?: number;
	total?: number | null;
	done?: boolean;
}

/** How long the app may stay silent before a check is given up (it probes several mirrors). */
const CHECK_LIMIT_MS = 90_000;
/** After a finished download the app stops this server; silence beyond this means the install failed. */
const INSTALL_STALL_MS = 5 * 60_000;

/**
 * Updating the server of a desktop app from any client: a browser on the same machine, or another device's app. The server
 * cannot replace its own files, so it asks the app that started it (stdout request, stdin answer). A server started any
 * other way (container, plain node) is `managed: false` and reports that instead.
 */
export class ShellUpdate {
	private view: ServerUpdateView;
	private timer: NodeJS.Timeout | undefined;

	private readonly say: (line: string) => void;
	/** Set when no desktop app hosts this server: it updates itself (see `selfUpdate`). */
	private readonly self: boolean;
	private readonly env: NodeJS.ProcessEnv;
	private readonly exit: () => void;

	constructor(env: NodeJS.ProcessEnv = process.env, say: (line: string) => void = (line) => console.log(line), exit: () => void = () => process.exit(0)) {
		this.say = say;
		this.env = env;
		this.exit = exit;
		const app = env.BAMBAO_SHELL_UPDATE === "1";
		this.self = !app && (Boolean(env.BAMBAO_UPDATE_COMMAND?.trim()) || (env.BAMBAO_SELF_UPDATE === "1" && existsSync(join(ROOT, ".git"))));
		this.view = { managed: app || this.self, version: env.BAMBAO_APP_VERSION?.trim() || null, phase: "idle", received: 0, total: null };
	}

	/** Start listening for the app's answers. */
	attach(input: NodeJS.ReadableStream = process.stdin): void {
		if (!this.view.managed || this.self) return;
		createInterface({ input }).on("line", (line) => this.onLine(line));
	}

	get(): ServerUpdateView {
		return { ...this.view };
	}

	check(preview: boolean): ServerUpdateView {
		if (!this.view.managed || this.view.phase === "checking" || this.view.phase === "installing") return this.get();
		this.set({ phase: "checking", error: undefined, latest: undefined, notes: undefined, received: 0, total: null }, CHECK_LIMIT_MS);
		if (this.self) {
			void this.selfCheck();
			return this.get();
		}
		this.say(`BAMBAO_UPDATE check ${preview ? "preview" : "stable"}`);
		return this.get();
	}

	install(): ServerUpdateView {
		if (!this.view.managed || this.view.phase !== "available") return this.get();
		this.set({ phase: "installing", error: undefined, received: 0, total: null }, INSTALL_STALL_MS);
		if (this.self) {
			void this.selfInstall();
			return this.get();
		}
		this.say("BAMBAO_UPDATE install");
		return this.get();
	}

	/** With a custom command the server cannot tell what is new, so it offers the update whenever asked. Otherwise: is origin ahead? */
	private async selfCheck(): Promise<void> {
		if (this.env.BAMBAO_UPDATE_COMMAND?.trim()) return void this.set({ phase: "available", latest: undefined, notes: undefined });
		try {
			await run("git", ["fetch", "--quiet"]);
			const behind = Number((await run("git", ["rev-list", "--count", "HEAD..@{u}"])).trim());
			if (!behind) return void this.set({ phase: "uptodate" });
			const log = await run("git", ["log", "--format=%s", "-n", "10", "HEAD..@{u}"]);
			this.set({ phase: "available", latest: `+${behind}`, notes: log.trim() });
		} catch (e) {
			this.set({ phase: "error", error: e instanceof Error ? e.message : String(e) });
		}
	}

	/** Run the update, then exit so the process manager (docker restart policy, systemd, pm2) starts the new version. */
	private async selfInstall(): Promise<void> {
		try {
			const cmd = this.env.BAMBAO_UPDATE_COMMAND?.trim();
			if (cmd) await run(cmd, [], true);
			else {
				await run("git", ["pull", "--ff-only"]);
				await run("pnpm", ["install", "--frozen-lockfile"]);
				if (existsSync(join(ROOT, "apps/web/package.json"))) await run("pnpm", ["--filter", "@bambao/web", "build"]);
			}
			this.set({ phase: "installing", received: 0, total: null }, INSTALL_STALL_MS);
			setTimeout(this.exit, 1000);
		} catch (e) {
			this.set({ phase: "error", error: e instanceof Error ? e.message : String(e) });
		}
	}

	onLine(line: string): void {
		if (!line.startsWith("UPDATE ")) return;
		let r: ShellReply;
		try {
			r = JSON.parse(line.slice(7)) as ShellReply;
		} catch {
			return;
		}
		if (r.state === "available") this.set({ phase: "available", latest: r.version, notes: r.notes ?? undefined });
		else if (r.state === "uptodate") this.set({ phase: "uptodate" });
		else if (r.state === "error") this.set({ phase: "error", error: r.error ?? "unknown error" });
		else if (r.state === "installing") this.set({ phase: "installing", received: r.received ?? this.view.received, total: r.total ?? this.view.total }, INSTALL_STALL_MS);
	}

	/** Change the view; `limit` re-arms the watchdog, otherwise it is cleared. */
	private set(patch: Partial<ServerUpdateView>, limit?: number): void {
		clearTimeout(this.timer);
		this.view = { ...this.view, ...patch };
		if (limit) {
			this.timer = setTimeout(() => {
				this.view = { ...this.view, phase: "error", error: "no answer from the app" };
			}, limit);
			this.timer.unref();
		}
	}
}

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");

/** Run a program (or, with `shell`, a command line) in the checkout and return its output; a failure carries the tail of stderr. */
function run(file: string, args: string[], shell = false): Promise<string> {
	return new Promise((resolve, reject) => {
		const done = (err: Error | null, out: string, errOut: string) => (err ? reject(new Error((errOut || err.message).trim().split("\n").slice(-6).join("\n"))) : resolve(out));
		if (shell) spawn(file, { shell: true, cwd: ROOT, stdio: "ignore" }).on("error", reject).on("exit", (code) => (code === 0 ? resolve("") : reject(new Error(`update command exited with ${code}`))));
		else execFile(file, args, { cwd: ROOT, timeout: 10 * 60_000, maxBuffer: 4 << 20, shell: process.platform === "win32" }, (err, out, errOut) => done(err, out, errOut));
	});
}
