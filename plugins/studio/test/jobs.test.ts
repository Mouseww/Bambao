import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { JobQueue, type StudioJob } from "../src/jobs.ts";

let dir: string;
let file: string;
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "jobs-"));
	file = join(dir, "jobs.json");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const base = { workspace: "w", work: "a", kind: "t", category: "text" as const, title: "T" };
const gate = () => {
	let open!: () => void;
	const p = new Promise<void>((r) => (open = r));
	return { p, open };
};

describe("JobQueue", () => {
	it("runs a job to done and keeps its output", async () => {
		const q = new JobQueue({ file });
		await q.load();
		q.register("t", async (_j, run) => {
			run.progress(1, 2, "half");
			return { ok: 1 };
		});
		const job = q.enqueue(base);
		await q.idle();
		expect(q.get(job.id)).toMatchObject({ status: "done", output: { ok: 1 }, attempt: 1 });
		expect(q.get(job.id)?.progress?.done).toBe(2);
	});

	it("marks a throwing job failed with its message, and retry runs it again", async () => {
		const q = new JobQueue({ file });
		await q.load();
		let n = 0;
		q.register("t", async () => {
			if (++n === 1) throw new Error("boom");
			return "fine";
		});
		const job = q.enqueue(base);
		await q.idle();
		expect(q.get(job.id)).toMatchObject({ status: "failed", error: "boom" });
		q.retry(job.id);
		await q.idle();
		expect(q.get(job.id)).toMatchObject({ status: "done", attempt: 2 });
	});

	it("respects the per-category limit", async () => {
		const q = new JobQueue({ file, limits: { text: 1 } });
		await q.load();
		const g = gate();
		let live = 0;
		let peak = 0;
		q.register("t", async () => {
			peak = Math.max(peak, ++live);
			await g.p;
			live--;
		});
		q.enqueue(base);
		q.enqueue(base);
		await new Promise((r) => setTimeout(r, 20));
		expect(peak).toBe(1);
		expect(q.list().filter((j) => j.status === "queued")).toHaveLength(1);
		g.open();
		await q.idle();
		expect(q.list().every((j) => j.status === "done")).toBe(true);
	});

	it("cancel aborts a running handler", async () => {
		const q = new JobQueue({ file });
		await q.load();
		let aborted = false;
		q.register("t", (_j, run) => new Promise((_, rej) => run.signal.addEventListener("abort", () => ((aborted = true), rej(new Error("x"))))));
		const job = q.enqueue(base);
		await new Promise((r) => setTimeout(r, 10));
		q.cancel(job.id);
		await q.idle();
		expect(aborted).toBe(true);
		expect(q.get(job.id)?.status).toBe("cancelled");
		expect(() => q.cancel(job.id)).toThrow("已结束");
	});

	it("pause stops a running job and resume starts it again; the stale run cannot overwrite the new one", async () => {
		const q = new JobQueue({ file });
		await q.load();
		const g = gate();
		let calls = 0;
		q.register("t", async () => {
			calls++;
			if (calls === 1) {
				await g.p;
				return "old";
			}
			return "new";
		});
		const job = q.enqueue(base);
		await new Promise((r) => setTimeout(r, 10));
		q.pause(job.id);
		expect(q.get(job.id)?.status).toBe("paused");
		q.resume(job.id);
		await q.idle();
		g.open();
		await new Promise((r) => setTimeout(r, 10));
		expect(q.get(job.id)).toMatchObject({ status: "done", output: "new" });
	});

	it("a job waiting for the user stays paused until resumed", async () => {
		const q = new JobQueue({ file });
		await q.load();
		q.register("t", async () => "ok");
		const job = q.enqueue({ ...base, needsUser: true });
		await q.idle();
		expect(q.get(job.id)).toMatchObject({ status: "paused", needsUser: true });
		q.resume(job.id);
		await q.idle();
		expect(q.get(job.id)?.status).toBe("done");
	});

	it("puts running jobs back in the queue after a restart", async () => {
		const q1 = new JobQueue({ file });
		await q1.load();
		const g = gate();
		q1.register("t", () => g.p);
		const job = q1.enqueue(base);
		await new Promise((r) => setTimeout(r, 10));
		await q1.idle().catch(() => {});
		q1.dispose();
		const q2 = new JobQueue({ file });
		await q2.load();
		expect(q2.get(job.id)?.status).toBe("queued");
		q2.register("t", async () => "again");
		await q2.idle();
		expect(q2.get(job.id)).toMatchObject({ status: "done", output: "again" });
	});

	it("reports changes and survives a throwing listener", async () => {
		const seen: string[] = [];
		const q = new JobQueue({
			file,
			onChange: (j: StudioJob) => {
				seen.push(j.status);
				throw new Error("listener");
			},
		});
		await q.load();
		q.register("t", async () => 1);
		q.enqueue(base);
		await q.idle();
		expect(seen).toEqual(["queued", "running", "done"]);
	});

	it("forget drops a work's jobs", async () => {
		const q = new JobQueue({ file });
		await q.load();
		q.enqueue(base);
		q.enqueue({ ...base, work: "b" });
		q.forget("w", "a");
		expect(q.list().map((j) => j.work)).toEqual(["b"]);
	});

	it("wait resolves when a job finishes and rejects when its signal aborts", async () => {
		const q = new JobQueue({ file });
		await q.load();
		const g = gate();
		q.register("t", async () => {
			await g.p;
			return "x";
		});
		const job = q.enqueue(base);
		const waiting = q.wait(job.id);
		g.open();
		expect((await waiting).status).toBe("done");
		expect((await q.wait(job.id)).status).toBe("done");
		const slow = q.enqueue({ ...base, kind: "none" });
		const ac = new AbortController();
		const p = q.wait(slow.id, ac.signal);
		ac.abort(new Error("stop"));
		await expect(p).rejects.toThrow("stop");
	});
});
