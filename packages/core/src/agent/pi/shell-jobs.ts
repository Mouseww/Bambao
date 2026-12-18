import { StringDecoder } from "node:string_decoder";

/** Most output a job keeps; older text is dropped and reported to the reader. */
const MAX_KEPT_CHARS = 256 * 1024;
/** Live jobs per chat. A new one is refused beyond this, so a runaway model cannot pile up processes. */
export const MAX_LIVE_JOBS = 8;

export interface JobSnapshot {
	id: string;
	command: string;
	running: boolean;
	exitCode: number | undefined;
	/** Output that arrived since the previous read. */
	output: string;
	/** Characters of older output that were dropped before this read. */
	dropped: number;
	elapsedMs: number;
}

/** One shell command that was moved to the background. Output is kept as text with an absolute read cursor. */
export class ShellJob {
	readonly id: string;
	readonly command: string;
	readonly startedAt = Date.now();
	exitCode: number | undefined;
	running = true;
	private text = "";
	/** Absolute index (in all text ever produced) of `text[0]`. */
	private base = 0;
	private cursor = 0;
	private readonly decoder = new StringDecoder("utf8");
	private readonly waiters = new Set<() => void>();
	private readonly abortFn: () => void;

	constructor(id: string, command: string, abort: () => void) {
		this.id = id;
		this.command = command;
		this.abortFn = abort;
	}

	append(data: Buffer): void {
		this.text += this.decoder.write(data);
		if (this.text.length > MAX_KEPT_CHARS) {
			const cut = this.text.length - MAX_KEPT_CHARS;
			this.text = this.text.slice(cut);
			this.base += cut;
		}
		this.wake();
	}

	finish(exitCode: number): void {
		if (!this.running) return;
		this.text += this.decoder.end();
		this.running = false;
		this.exitCode = exitCode;
		this.wake();
	}

	kill(): void {
		if (this.running) this.abortFn();
	}

	/** Resolves when new output arrives, the job ends, or `ms` pass; whichever is first. */
	waitForChange(ms: number, signal?: AbortSignal): Promise<void> {
		if (!this.running || this.cursor < this.base + this.text.length || ms <= 0) return Promise.resolve();
		return new Promise((resolve) => {
			const done = () => {
				clearTimeout(timer);
				this.waiters.delete(done);
				signal?.removeEventListener("abort", done);
				resolve();
			};
			const timer = setTimeout(done, ms);
			this.waiters.add(done);
			signal?.addEventListener("abort", done, { once: true });
		});
	}

	/** Output since the last read; moves the cursor. */
	read(): JobSnapshot {
		const end = this.base + this.text.length;
		const dropped = Math.max(0, this.base - this.cursor);
		const output = this.text.slice(Math.max(0, this.cursor - this.base));
		this.cursor = end;
		return { id: this.id, command: this.command, running: this.running, exitCode: this.exitCode, output, dropped, elapsedMs: Date.now() - this.startedAt };
	}

	private wake(): void {
		for (const w of [...this.waiters]) w();
	}
}

/** The background shell commands of one chat. Disposing the chat stops every one that still runs. */
export class ShellJobs {
	private readonly jobs = new Map<string, ShellJob>();
	private seq = 0;

	live(): number {
		let n = 0;
		for (const j of this.jobs.values()) if (j.running) n++;
		return n;
	}

	/** Undefined when the chat already has too many running jobs. */
	add(command: string, abort: () => void): ShellJob | undefined {
		if (this.live() >= MAX_LIVE_JOBS) return undefined;
		const job = new ShellJob(`job${++this.seq}`, command.slice(0, 200), abort);
		this.jobs.set(job.id, job);
		return job;
	}

	get(id: string): ShellJob | undefined {
		return this.jobs.get(id);
	}

	list(): ShellJob[] {
		return [...this.jobs.values()];
	}

	dispose(): void {
		for (const j of this.jobs.values()) j.kill();
		this.jobs.clear();
	}
}
