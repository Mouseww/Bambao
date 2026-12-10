import { randomUUID } from "node:crypto";
import { readJson, writeJsonAtomic } from "./fsx.ts";

export type JobStatus = "queued" | "running" | "paused" | "done" | "failed" | "cancelled";
export type JobCategory = "text" | "image" | "video" | "publish";

export interface StudioJob {
	id: string;
	workspace: string;
	work: string;
	/** novel.chapter, comic.panel, video.shot, publish.wechat ... */
	kind: string;
	category: JobCategory;
	title: string;
	status: JobStatus;
	progress?: { done: number; total: number; note?: string };
	/** How many times the handler has been started. */
	attempt: number;
	error?: string;
	/** True while the job waits for the user (for example a cost confirmation) rather than for a free slot. */
	needsUser?: boolean;
	createdAt: number;
	updatedAt: number;
	input: unknown;
	output?: unknown;
}

export interface JobRunCtx {
	signal: AbortSignal;
	progress(done: number, total: number, note?: string): void;
}

export type JobHandler = (job: StudioJob, run: JobRunCtx) => Promise<unknown>;

export type Limits = Record<JobCategory, number>;
export const DEFAULT_LIMITS: Limits = { text: 3, image: 2, video: 1, publish: 1 };

const KEEP_FINISHED = 300;

interface Running {
	token: number;
	abort: AbortController;
	reason?: "pause" | "cancel";
}

export interface JobQueueOptions {
	file: string;
	limits?: Partial<Limits>;
	/** Called after any job changes; used to push to watching clients. */
	onChange?: (job: StudioJob) => void;
}

export class JobQueue {
	private jobs: StudioJob[] = [];
	private handlers = new Map<string, JobHandler>();
	private running = new Map<string, Running>();
	private limits: Limits;
	private token = 0;
	private saving: Promise<void> = Promise.resolve();
	private loaded = false;
	private waiters = new Map<string, Array<(job: StudioJob) => void>>();

	private opts: JobQueueOptions;

	constructor(opts: JobQueueOptions) {
		this.opts = opts;
		this.limits = { ...DEFAULT_LIMITS, ...opts.limits };
	}

	/** Read the file. Jobs that were running when the app stopped go back to the queue. */
	async load(): Promise<void> {
		const saved = await readJson<StudioJob[]>(this.opts.file, () => []);
		this.jobs = (Array.isArray(saved) ? saved : []).map((j) => (j.status === "running" ? { ...j, status: "queued" as const } : j));
		this.loaded = true;
		this.pump();
	}

	register(kind: string, handler: JobHandler): void {
		this.handlers.set(kind, handler);
		this.pump();
	}

	list(filter?: { workspace?: string; work?: string; status?: JobStatus }): StudioJob[] {
		return this.jobs
			.filter((j) => (!filter?.workspace || j.workspace === filter.workspace) && (!filter?.work || j.work === filter.work) && (!filter?.status || j.status === filter.status))
			.sort((a, b) => b.createdAt - a.createdAt);
	}

	get(id: string): StudioJob | undefined {
		return this.jobs.find((j) => j.id === id);
	}

	enqueue(input: { workspace: string; work: string; kind: string; category: JobCategory; title: string; input?: unknown; needsUser?: boolean }): StudioJob {
		const now = Date.now();
		const job: StudioJob = {
			id: randomUUID(),
			workspace: input.workspace,
			work: input.work,
			kind: input.kind,
			category: input.category,
			title: input.title,
			status: input.needsUser ? "paused" : "queued",
			attempt: 0,
			needsUser: input.needsUser,
			createdAt: now,
			updatedAt: now,
			input: input.input,
		};
		this.jobs.push(job);
		this.changed(job);
		this.pump();
		return job;
	}

	pause(id: string): StudioJob {
		const job = this.must(id);
		if (job.status !== "queued" && job.status !== "running") throw new Error("只有排队或运行中的任务可以暂停");
		this.stopRun(id, "pause");
		return this.set(job, { status: "paused" });
	}

	resume(id: string): StudioJob {
		const job = this.must(id);
		if (job.status !== "paused") throw new Error("只有已暂停的任务可以继续");
		const next = this.set(job, { status: "queued", needsUser: undefined });
		this.pump();
		return next;
	}

	cancel(id: string): StudioJob {
		const job = this.must(id);
		if (job.status === "done" || job.status === "cancelled") throw new Error("任务已结束");
		this.stopRun(id, "cancel");
		return this.set(job, { status: "cancelled", needsUser: undefined });
	}

	retry(id: string): StudioJob {
		const job = this.must(id);
		if (job.status !== "failed" && job.status !== "cancelled") throw new Error("只有失败或已取消的任务可以重试");
		const next = this.set(job, { status: "queued", error: undefined, progress: undefined });
		this.pump();
		return next;
	}

	/** Remove finished jobs of one work (used when the work is deleted). */
	forget(workspace: string, work: string): void {
		for (const j of this.jobs.filter((x) => x.workspace === workspace && x.work === work)) this.stopRun(j.id, "cancel");
		this.jobs = this.jobs.filter((j) => !(j.workspace === workspace && j.work === work));
		this.save();
	}

	/** Resolves when every running job has settled and nothing more can start; for tests and shutdown. */
	async idle(): Promise<void> {
		for (let i = 0; i < 1000; i++) {
			await this.saving;
			if (this.running.size === 0 && !this.nextStartable()) return;
			await new Promise((r) => setTimeout(r, 5));
		}
	}

	dispose(): void {
		for (const id of [...this.running.keys()]) this.stopRun(id, "pause");
	}

	private must(id: string): StudioJob {
		const job = this.get(id);
		if (!job) throw new Error("任务不存在");
		return job;
	}

	private stopRun(id: string, reason: "pause" | "cancel"): void {
		const run = this.running.get(id);
		if (!run) return;
		run.reason = reason;
		run.abort.abort(new Error(reason));
		this.running.delete(id);
	}

	private set(job: StudioJob, patch: Partial<StudioJob>): StudioJob {
		Object.assign(job, patch, { updatedAt: Date.now() });
		this.changed(job);
		return job;
	}

	/** Resolves when the job is done, failed or cancelled (a pause does not count). Rejects if `signal` aborts first. */
	wait(id: string, signal?: AbortSignal): Promise<StudioJob> {
		const job = this.must(id);
		if (job.status === "done" || job.status === "failed" || job.status === "cancelled") return Promise.resolve(job);
		return new Promise((resolve, reject) => {
			const list = this.waiters.get(id) ?? [];
			const fn = (j: StudioJob) => {
				signal?.removeEventListener("abort", onAbort);
				resolve(j);
			};
			const onAbort = () => {
				this.waiters.set(id, (this.waiters.get(id) ?? []).filter((x) => x !== fn));
				reject(signal!.reason);
			};
			list.push(fn);
			this.waiters.set(id, list);
			signal?.addEventListener("abort", onAbort, { once: true });
		});
	}

	private changed(job: StudioJob): void {
		if (job.status === "done" || job.status === "failed" || job.status === "cancelled") {
			const list = this.waiters.get(job.id);
			this.waiters.delete(job.id);
			for (const fn of list ?? []) fn(job);
		}
		this.save();
		try {
			this.opts.onChange?.(job);
		} catch {
			// A throwing listener must not break the queue.
		}
	}

	private save(): void {
		if (!this.loaded && this.jobs.length === 0) return;
		const finished = this.jobs.filter((j) => j.status === "done" || j.status === "cancelled" || j.status === "failed").sort((a, b) => a.updatedAt - b.updatedAt);
		if (finished.length > KEEP_FINISHED) {
			const drop = new Set(finished.slice(0, finished.length - KEEP_FINISHED).map((j) => j.id));
			this.jobs = this.jobs.filter((j) => !drop.has(j.id));
		}
		const snapshot = JSON.parse(JSON.stringify(this.jobs)) as StudioJob[];
		this.saving = this.saving.then(() => writeJsonAtomic(this.opts.file, snapshot)).catch(() => {});
	}

	private count(category: JobCategory): number {
		let n = 0;
		for (const id of this.running.keys()) if (this.get(id)?.category === category) n++;
		return n;
	}

	private nextStartable(): StudioJob | undefined {
		return this.jobs
			.filter((j) => j.status === "queued" && this.handlers.has(j.kind) && this.count(j.category) < this.limits[j.category])
			.sort((a, b) => a.createdAt - b.createdAt)[0];
	}

	private pump(): void {
		if (!this.loaded) return;
		for (let job = this.nextStartable(); job; job = this.nextStartable()) this.start(job);
	}

	private start(job: StudioJob): void {
		const handler = this.handlers.get(job.kind)!;
		const run: Running = { token: ++this.token, abort: new AbortController() };
		this.running.set(job.id, run);
		this.set(job, { status: "running", attempt: job.attempt + 1, error: undefined });
		const ctx: JobRunCtx = {
			signal: run.abort.signal,
			progress: (done, total, note) => {
				if (this.running.get(job.id) !== run) return;
				this.set(job, { progress: { done, total, note } });
			},
		};
		Promise.resolve()
			.then(() => handler(job, ctx))
			.then(
				(output) => {
					if (this.running.get(job.id) !== run) return;
					this.running.delete(job.id);
					this.set(job, { status: "done", output, progress: job.progress ? { ...job.progress, done: job.progress.total } : undefined });
				},
				(err) => {
					if (this.running.get(job.id) !== run) return;
					this.running.delete(job.id);
					this.set(job, { status: "failed", error: err instanceof Error ? err.message : String(err) });
				},
			)
			.finally(() => this.pump());
	}
}
