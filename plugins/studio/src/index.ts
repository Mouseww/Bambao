import { join, resolve } from "node:path";
import { definePlugin, type PluginContext } from "@bambao/plugin-sdk";
import { JobQueue, type StudioJob } from "./jobs.ts";
import { createWork, deleteWork, getWork, listWorks, renameWork, touchWork, updateWork } from "./works.ts";

const norm = (p: string) => resolve(p).replace(/[\\/]+$/, "").toLowerCase();

const str = (v: unknown, what: string): string => {
	if (typeof v !== "string" || !v.trim()) throw new Error(`缺少参数：${what}`);
	return v;
};

/** A workspace path from a client counts only if the user added it to the app. */
async function workspaceOf(ctx: PluginContext, params: Record<string, unknown>): Promise<string> {
	const wanted = norm(str(params.workspace, "workspace"));
	const found = (await ctx.workspaces()).find((w) => norm(w.path) === wanted);
	if (!found) throw new Error("工作区不存在，请先在侧栏添加");
	return found.path;
}

export interface StudioRuntime {
	ctx: PluginContext;
	jobs: JobQueue;
}

/** Other modules (novel, comic, video, publish) add their rpc methods and job handlers through this list. */
export type ModuleSetup = (rt: StudioRuntime, rpc: (method: string, handler: (params: Record<string, unknown>) => unknown) => void) => void;

const modules: ModuleSetup[] = [];
export function registerModule(m: ModuleSetup): void {
	modules.push(m);
}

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
		await jobs.load();
		ctx.onDispose(() => jobs.dispose());
		const rt: StudioRuntime = { ctx, jobs };

		ctx.rpc("works.list", async (p) => ({ works: await listWorks(await workspaceOf(ctx, p)) }));
		ctx.rpc("works.get", async (p) => ({ work: await getWork(await workspaceOf(ctx, p), str(p.name, "name")) }));
		ctx.rpc("works.create", async (p) => {
			const work = await createWork(await workspaceOf(ctx, p), { title: p.title, genre: p.genre, description: p.description, kinds: p.kinds });
			ctx.notifyChanged();
			return { work };
		});
		ctx.rpc("works.update", async (p) => {
			const work = await updateWork(await workspaceOf(ctx, p), str(p.name, "name"), { title: undefined, genre: p.genre as string, description: p.description as string, kinds: p.kinds as never });
			ctx.notifyChanged();
			return { work };
		});
		ctx.rpc("works.rename", async (p) => {
			const work = await renameWork(await workspaceOf(ctx, p), str(p.name, "name"), p.title);
			ctx.notifyChanged();
			return { work };
		});
		ctx.rpc("works.delete", async (p) => {
			const ws = await workspaceOf(ctx, p);
			const name = str(p.name, "name");
			await deleteWork(ws, name);
			jobs.forget(ws, name);
			ctx.notifyChanged();
			return { ok: true };
		});

		ctx.rpc("jobs.list", async (p) => {
			const ws = await workspaceOf(ctx, p);
			return { jobs: jobs.list({ workspace: ws, work: typeof p.work === "string" ? p.work : undefined }) };
		});
		const ownJob = async (p: Record<string, unknown>): Promise<StudioJob> => {
			const ws = await workspaceOf(ctx, p);
			const job = jobs.get(str(p.id, "id"));
			if (!job || job.workspace !== ws) throw new Error("任务不存在");
			return job;
		};
		ctx.rpc("jobs.pause", async (p) => ({ job: jobs.pause((await ownJob(p)).id) }));
		ctx.rpc("jobs.resume", async (p) => ({ job: jobs.resume((await ownJob(p)).id) }));
		ctx.rpc("jobs.cancel", async (p) => ({ job: jobs.cancel((await ownJob(p)).id) }));
		ctx.rpc("jobs.retry", async (p) => ({ job: jobs.retry((await ownJob(p)).id) }));

		for (const m of modules) m(rt, (method, handler) => ctx.rpc(method, handler));
	},
});

export { touchWork };
