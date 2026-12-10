import { join } from "node:path";
import { definePlugin } from "@bambao/plugin-sdk";
import { JobQueue, type StudioJob } from "./jobs.ts";
import { setupComic } from "./comic/module.ts";
import { setupNovel } from "./novel/module.ts";
import { setupPublish } from "./publish/module.ts";
import { setupVideo } from "./video/module.ts";
import { type StudioRuntime, str, workspaceOf } from "./runtime.ts";
import { createWork, deleteWork, getWork, listWorks, renameWork, updateWork } from "./works.ts";

export type { StudioRuntime } from "./runtime.ts";

export default definePlugin({
	name: "studio",
	version: "0.1.0",
	optional: true,
	async setup(ctx) {
		const jobs = new JobQueue({
			file: join(ctx.dataDir, "jobs.json"),
			onChange: (job: StudioJob) => {
				ctx.stream.publish("jobs", { job });
			},
		});
		const rt: StudioRuntime = { ctx, jobs };
		const rpc = (method: string, handler: (params: Record<string, unknown>) => unknown) => ctx.rpc(method, handler);

		rpc("works.list", async (p) => ({ works: await listWorks(await workspaceOf(ctx, p)) }));
		rpc("works.get", async (p) => ({ work: await getWork(await workspaceOf(ctx, p), str(p.name, "name")) }));
		rpc("works.create", async (p) => {
			const work = await createWork(await workspaceOf(ctx, p), { title: p.title, genre: p.genre, description: p.description, kinds: p.kinds });
			ctx.notifyChanged();
			return { work };
		});
		rpc("works.update", async (p) => {
			const work = await updateWork(await workspaceOf(ctx, p), str(p.name, "name"), { genre: p.genre as string, description: p.description as string, kinds: p.kinds as never });
			ctx.notifyChanged();
			return { work };
		});
		rpc("works.rename", async (p) => {
			const work = await renameWork(await workspaceOf(ctx, p), str(p.name, "name"), p.title);
			ctx.notifyChanged();
			return { work };
		});
		rpc("works.delete", async (p) => {
			const ws = await workspaceOf(ctx, p);
			const name = str(p.name, "name");
			await deleteWork(ws, name);
			jobs.forget(ws, name);
			ctx.notifyChanged();
			return { ok: true };
		});

		rpc("jobs.list", async (p) => {
			const ws = await workspaceOf(ctx, p);
			return { jobs: jobs.list({ workspace: ws, work: typeof p.work === "string" ? p.work : undefined }) };
		});
		const ownJob = async (p: Record<string, unknown>): Promise<StudioJob> => {
			const ws = await workspaceOf(ctx, p);
			const job = jobs.get(str(p.id, "id"));
			if (!job || job.workspace !== ws) throw new Error("任务不存在");
			return job;
		};
		rpc("jobs.pause", async (p) => ({ job: jobs.pause((await ownJob(p)).id) }));
		rpc("jobs.resume", async (p) => ({ job: jobs.resume((await ownJob(p)).id) }));
		rpc("jobs.cancel", async (p) => ({ job: jobs.cancel((await ownJob(p)).id) }));
		rpc("jobs.retry", async (p) => ({ job: jobs.retry((await ownJob(p)).id) }));

		// Handlers must be registered before the queue loads, so jobs left over from a restart can start at once.
		setupNovel(rt, rpc);
		setupComic(rt, rpc);
		setupVideo(rt, rpc);
		setupPublish(rt, rpc, { dataDir: ctx.dataDir });
		await jobs.load();
		ctx.onDispose(() => jobs.dispose());
	},
});
