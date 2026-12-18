import { describe, expect, it, vi } from "vitest";
import type { BashOperations } from "@earendil-works/pi-coding-agent";
import { ShellJobs } from "../src/agent/pi/shell-jobs.ts";
import { softOperations } from "../src/agent/pi/soft-shell.ts";

const log = { warn: vi.fn() };
const FAST = { idleMs: 60, wallMs: 400, checkMs: 10 };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A fake shell: `script` gets the data sink and the abort signal, resolves with the exit code. */
function fake(script: (emit: (s: string) => void, signal: AbortSignal | undefined) => Promise<number>): BashOperations {
	return {
		exec: async (_command, _cwd, o) => {
			const exitCode = await script((s) => o.onData(Buffer.from(s)), o.signal);
			if (o.signal?.aborted) throw new Error("aborted");
			return { exitCode };
		},
	};
}
const waitAbort = (signal?: AbortSignal) => new Promise<number>((r) => signal?.addEventListener("abort", () => r(137)));

describe("softOperations", () => {
	it("passes a command that finishes in time straight through", async () => {
		const jobs = new ShellJobs();
		const seen: string[] = [];
		const ops = softOperations(fake(async (emit) => (emit("hi"), 0)), jobs, log, FAST);
		const r = await ops.exec("echo hi", ".", { onData: (d) => seen.push(String(d)), env: undefined });
		expect(r.exitCode).toBe(0);
		expect(seen).toEqual(["hi"]);
		expect(jobs.list()).toHaveLength(0);
	});

	it("moves a silent command to the background and keeps collecting its output", async () => {
		const jobs = new ShellJobs();
		const seen: string[] = [];
		let finish: (code: number) => void = () => {};
		const ops = softOperations(
			fake(
				(emit) =>
					new Promise<number>((r) => {
						emit("started\n");
						finish = (code) => {
							emit("late\n");
							r(code);
						};
					}),
			),
			jobs,
			log,
			FAST,
		);
		const r = await ops.exec("npm run dev", ".", { onData: (d) => seen.push(String(d)), env: undefined });
		expect(r.exitCode).toBe(0);
		expect(seen.join("")).toContain("started");
		expect(seen.join("")).toMatch(/job1/);
		const job = jobs.get("job1");
		expect(job?.running).toBe(true);
		finish(0);
		await sleep(5);
		const snap = job!.read();
		expect(snap.running).toBe(false);
		expect(snap.exitCode).toBe(0);
		expect(snap.output).toBe("late\n");
		// Output after the move never reaches the finished tool call.
		expect(seen.join("")).not.toContain("late");
	});

	it("keeps a command that keeps printing until the wall limit", async () => {
		const jobs = new ShellJobs();
		const ops = softOperations(
			fake(async (emit, signal) => {
				while (!signal?.aborted) {
					emit(".");
					await sleep(20);
				}
				return 137;
			}),
			jobs,
			log,
			FAST,
		);
		const started = Date.now();
		await ops.exec("tail -f log", ".", { onData: () => {}, env: undefined });
		const took = Date.now() - started;
		expect(took).toBeGreaterThanOrEqual(350);
		expect(jobs.get("job1")?.running).toBe(true);
		jobs.dispose();
	});

	it("leaves a call with an explicit timeout alone", async () => {
		const jobs = new ShellJobs();
		const base: BashOperations = { exec: vi.fn(async () => ({ exitCode: 3 })) };
		const ops = softOperations(base, jobs, log, FAST);
		const r = await ops.exec("slow", ".", { onData: () => {}, timeout: 600, env: undefined });
		expect(r.exitCode).toBe(3);
		expect(base.exec).toHaveBeenCalledWith("slow", ".", expect.objectContaining({ timeout: 600 }));
	});

	it("aborts the command when the turn is aborted before the move", async () => {
		const jobs = new ShellJobs();
		const ops = softOperations(fake((_e, signal) => waitAbort(signal)), jobs, log, { ...FAST, idleMs: 5_000 });
		const ctrl = new AbortController();
		const run = ops.exec("sleep 99", ".", { onData: () => {}, signal: ctrl.signal, env: undefined });
		await sleep(20);
		ctrl.abort();
		await expect(run).rejects.toThrow("aborted");
	});

	it("shell_kill style abort ends a background job", async () => {
		const jobs = new ShellJobs();
		const ops = softOperations(fake((_e, signal) => waitAbort(signal)), jobs, log, FAST);
		await ops.exec("server", ".", { onData: () => {}, env: undefined });
		const job = jobs.get("job1")!;
		job.kill();
		await job.waitForChange(500);
		expect(job.running).toBe(false);
		expect(job.exitCode).toBe(1);
	});

	it("keeps waiting when too many jobs already run", async () => {
		const jobs = new ShellJobs();
		for (let i = 0; i < 8; i++) jobs.add(`c${i}`, () => {});
		let end: (n: number) => void = () => {};
		const ops = softOperations(fake(() => new Promise<number>((r) => (end = r))), jobs, log, FAST);
		let settled = false;
		const run = ops.exec("x", ".", { onData: () => {}, env: undefined }).then((r) => ((settled = true), r));
		await sleep(150);
		expect(settled).toBe(false);
		end(0);
		expect((await run).exitCode).toBe(0);
	});
});

describe("ShellJob", () => {
	it("hands out only new output and reports dropped text", () => {
		const jobs = new ShellJobs();
		const job = jobs.add("c", () => {})!;
		job.append(Buffer.from("a"));
		expect(job.read().output).toBe("a");
		job.append(Buffer.from("b"));
		expect(job.read().output).toBe("b");
		expect(job.read().output).toBe("");
		job.append(Buffer.from("x".repeat(300 * 1024)));
		const s = job.read();
		expect(s.dropped).toBeGreaterThan(0);
		expect(s.output.length).toBe(256 * 1024);
	});

	it("waitForChange wakes on output and on exit", async () => {
		const jobs = new ShellJobs();
		const job = jobs.add("c", () => {})!;
		const w = job.waitForChange(5_000);
		job.append(Buffer.from("x"));
		await w;
		job.read();
		const w2 = job.waitForChange(5_000);
		job.finish(0);
		await w2;
		expect(job.running).toBe(false);
	});
});
