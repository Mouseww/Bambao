import { readFile, stat } from "node:fs/promises";
import { extname, isAbsolute, join, relative, resolve } from "node:path";
import { Type } from "typebox";
import { definePlugin, type PluginContext } from "@bambao/plugin-sdk";
import { PROTOCOL_DEFAULTS } from "./adapters/index.ts";
import { MediaService, NeedsConfirmation, type GenerateInput, type MediaJob, type SavedFile } from "./service.ts";
import type { MediaImage, MediaProvider } from "./types.ts";

export { MediaService, NeedsConfirmation } from "./service.ts";
export type { MediaJob, SavedFile } from "./service.ts";

const MIME: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif" };
const MAX_REF_BYTES = 20 * 1024 * 1024;
const VIDEO_WAIT_MS = 90_000;

async function loadImages(paths: unknown, base: string): Promise<MediaImage[]> {
	if (!Array.isArray(paths) || !paths.length) return [];
	const out: MediaImage[] = [];
	for (const raw of paths.slice(0, 8)) {
		if (typeof raw !== "string") continue;
		const file = isAbsolute(raw) ? raw : resolve(base, raw);
		const mimeType = MIME[extname(file).toLowerCase()];
		if (!mimeType) throw new Error(`参考图只支持 png / jpg / webp / gif：${raw}`);
		if ((await stat(file)).size > MAX_REF_BYTES) throw new Error(`参考图太大（超过 20 MB）：${raw}`);
		out.push({ mimeType, data: (await readFile(file)).toString("base64") });
	}
	return out;
}

const inside = (root: string, path: string) => {
	const rel = relative(resolve(root), resolve(path));
	return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
};

/** A folder a client names may only be inside a workspace the user added. */
async function checkedDir(ctx: PluginContext, dir: unknown): Promise<string> {
	if (typeof dir !== "string" || !dir) throw new Error("缺少保存目录");
	if (!(await ctx.workspaces()).some((w) => inside(w.path, dir))) throw new Error("保存目录必须在已添加的工作区里");
	return resolve(dir);
}

const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const text = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v : undefined);

function fromParams(kind: "image" | "video", p: Record<string, unknown>, images: MediaImage[]): GenerateInput {
	const prompt = text(p.prompt);
	if (!prompt) throw new Error("缺少提示词");
	return { kind, prompt, model: text(p.model), size: text(p.size), aspectRatio: text(p.aspectRatio), count: num(p.count), duration: num(p.duration), images };
}

const fileLines = (files: SavedFile[]) => files.map((f) => `- ${f.path}`).join("\n");

function jobSummary(job: MediaJob): string {
	if (job.status === "done") return `视频已完成，保存在：\n${fileLines(job.files)}`;
	if (job.status === "failed") return `视频生成失败：${job.error ?? "未知原因"}`;
	if (job.status === "cancelled") return "视频任务已取消。";
	return `任务 ${job.id} 仍在进行。完成后会自动保存到 ${job.saveDir}；用 media_job 查看进度，不要反复轮询。`;
}

export default definePlugin({
	name: "media",
	version: "0.1.0",
	optional: true,
	async setup(ctx) {
		const service = new MediaService({
			dir: ctx.dataDir,
			onJob: (job) => {
				ctx.stream.publish("jobs", { job });
				if (job.status !== "running") ctx.notifyChanged();
			},
		});
		service.startPolling();
		ctx.onDispose(() => service.stopPolling());

		// ---------- tools ----------

		ctx.tools.register({
			name: "generate_image",
			label: "生成图片",
			description: "Generate an image from a text prompt, or edit pictures when reference images are given. Saves the files under generated/ in the working folder and returns them.",
			promptSnippet: "generate_image: make or edit pictures with the user's configured image models",
			parameters: Type.Object({
				prompt: Type.String({ description: "What the picture should show" }),
				model: Type.Optional(Type.String({ description: "Model id, or providerId/modelId. Default: the configured default image model" })),
				size: Type.Optional(Type.String({ description: "e.g. 1024x1024; only if the model supports it" })),
				aspectRatio: Type.Optional(Type.String({ description: "e.g. 16:9, 3:4" })),
				count: Type.Optional(Type.Number({ description: "How many pictures (default 1)" })),
				images: Type.Optional(Type.Array(Type.String(), { description: "Paths of reference pictures: with them the call edits instead of drawing from scratch" })),
			}),
			async execute(_id, params, signal, _onUpdate, tctx) {
				const images = await loadImages(params.images, tctx.cwd);
				const r = await service.generateImage(fromParams("image", params, images), { saveDir: join(tctx.cwd, "generated"), signal });
				const out: Array<{ type: "text"; text: string } | { type: "image"; data: string; mimeType: string }> = [{ type: "text", text: `已生成 ${r.files.length} 张图片（${r.model}）：\n${fileLines(r.files)}` }];
				for (const f of r.files.slice(0, 4)) out.push({ type: "image", data: (await readFile(f.path)).toString("base64"), mimeType: f.mimeType });
				return { content: out, details: { files: r.files } };
			},
		});

		ctx.tools.register({
			name: "generate_video",
			label: "生成视频",
			description: "Generate a video from a prompt, optionally from a first-frame image. Costs money, so the user is asked first. Waits up to 90 seconds; if it is not ready it returns a job id and the file is saved when it finishes.",
			promptSnippet: "generate_video: make short videos (text-to-video or image-to-video)",
			parameters: Type.Object({
				prompt: Type.String(),
				model: Type.Optional(Type.String()),
				duration: Type.Optional(Type.Number({ description: "Seconds" })),
				aspectRatio: Type.Optional(Type.String()),
				image: Type.Optional(Type.String({ description: "Path of the first-frame picture" })),
			}),
			async execute(_id, params, signal, _onUpdate, tctx) {
				const images = await loadImages(params.image ? [params.image] : [], tctx.cwd);
				const input = fromParams("video", params, images);
				const saveDir = join(tctx.cwd, "generated");
				const run = (confirmed: boolean) => service.submitVideo(input, { saveDir, signal, confirmed, unattended: !tctx.hasUI });
				let job: MediaJob;
				try {
					job = await run(false);
				} catch (err) {
					if (!(err instanceof NeedsConfirmation)) throw err;
					const i = err.info;
					const cost = i.estimate ? `约 ${i.estimate.amount} ${i.estimate.currency}` : "费用未知";
					const ok = await tctx.ui.confirm("生成视频？", `模型 ${i.model}${i.seconds ? `，${i.seconds} 秒` : ""}，${cost}。今天已用 ${i.spentToday}${i.dailyLimit ? `，上限 ${i.dailyLimit}` : ""}。`);
					if (!ok) return { content: [{ type: "text", text: "用户没有同意生成视频。" }], isError: true };
					job = await run(true);
				}
				const done = (await service.waitJob(job.id, { timeoutMs: VIDEO_WAIT_MS, signal })) ?? job;
				return { content: [{ type: "text", text: jobSummary(done) }], details: { job: done } };
			},
		});

		ctx.tools.register({
			name: "media_job",
			label: "视频任务",
			description: "Check a video job started by generate_video and get its files when done.",
			parameters: Type.Object({ id: Type.String() }),
			annotations: { readOnlyHint: true },
			async execute(_id, params) {
				const job = await service.pollJob(String(params.id));
				if (!job) throw new Error("任务不存在");
				return { content: [{ type: "text", text: jobSummary(job) }], details: { job } };
			},
		});

		// ---------- rpc for the settings page and other plugins ----------

		ctx.rpc("providers.list", async () => ({ providers: await service.listProviders(), defaults: PROTOCOL_DEFAULTS }));
		ctx.rpc("providers.save", async (p) => ({ provider: await service.saveProvider(p.provider as MediaProvider) }));
		ctx.rpc("providers.delete", async (p) => (await service.deleteProvider(String(p.id)), { ok: true }));
		ctx.rpc("providers.test", async (p) => service.testProvider(String(p.id)));
		ctx.rpc("settings.get", async () => ({ settings: await service.getSettings(), usage: await service.usageToday() }));
		ctx.rpc("settings.save", async (p) => ({ settings: await service.saveSettings((p.settings ?? {}) as never) }));

		ctx.rpc("generate", async (p) => {
			const dir = await checkedDir(ctx, p.saveDir);
			const images = await loadImages(p.imagePaths, dir);
			return service.generateImage(fromParams("image", p, images), { saveDir: dir });
		});
		ctx.rpc("video.submit", async (p) => {
			const dir = await checkedDir(ctx, p.saveDir);
			const images = await loadImages(p.imagePaths, dir);
			try {
				return { job: await service.submitVideo(fromParams("video", p, images), { saveDir: dir, confirmed: p.confirmed === true }) };
			} catch (err) {
				if (err instanceof NeedsConfirmation) return { needsConfirmation: err.info };
				throw err;
			}
		});
		ctx.rpc("capabilities", async (p) => {
			const { provider, model, ref } = await service.pick("image", text(p.model));
			return { ref, protocol: provider.protocol, edit: model.caps.edit ?? (provider.protocol === "openai-images" || provider.protocol === "gemini") };
		});
		ctx.rpc("estimate", async (p) => {
			const kind = p.kind === "video" ? "video" : "image";
			const one = await service.quote(kind, text(p.model), { duration: num(p.duration), count: num(p.count) });
			const times = Math.max(1, Math.min(num(p.times) ?? 1, 500));
			return { ...one, times, total: one.estimate ? { amount: Math.round(one.estimate.amount * times * 10000) / 10000, currency: one.estimate.currency } : undefined };
		});
		ctx.rpc("job.get", async (p) => ({ job: await service.pollJob(String(p.id)) }));
		ctx.rpc("job.list", async () => ({ jobs: await service.listJobs() }));
		ctx.rpc("job.cancel", async (p) => ({ job: await service.cancelJob(String(p.id)) }));
	},
});
