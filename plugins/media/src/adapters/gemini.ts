import { failure, join, json } from "../http.ts";
import type { MediaAdapter, MediaAsset, MediaRequest, Resolved, TaskState } from "../types.ts";

export const geminiNative = (key: string): Record<string, string> => ({ "x-goog-api-key": key });

interface Part {
	text?: string;
	inlineData?: { mimeType?: string; data?: string };
	inline_data?: { mime_type?: string; data?: string };
}

const isImagen = (model: string) => /^imagen/i.test(model);
const isVeo = (model: string) => /^veo/i.test(model);

interface Operation {
	name?: string;
	done?: boolean;
	error?: { message?: string };
	response?: { generateVideoResponse?: { generatedSamples?: { video?: { uri?: string } }[]; raiMediaFilteredReasons?: string[] }; generatedVideos?: { video?: { uri?: string } }[] };
}

export const gemini: MediaAdapter = {
	protocol: "gemini",
	async submit(req: MediaRequest, p: Resolved, signal) {
		const post = (path: string, body: unknown) =>
			p.fetchImpl(join(p.baseUrl, path), { method: "POST", headers: { ...p.headers, "Content-Type": "application/json" }, body: JSON.stringify(body), signal });

		if (req.kind === "video" || isVeo(req.model)) {
			const instance: Record<string, unknown> = { prompt: req.prompt };
			const first = req.images?.[0];
			if (first) instance.image = { bytesBase64Encoded: first.data, mimeType: first.mimeType };
			const parameters: Record<string, unknown> = {};
			if (req.aspectRatio) parameters.aspectRatio = req.aspectRatio;
			if (req.duration) parameters.durationSeconds = req.duration;
			const op = await json<Operation>(await post(`models/${req.model}:predictLongRunning`, { instances: [instance], parameters }));
			if (!op.name) throw new Error("Veo 没有返回任务名");
			return { taskId: op.name };
		}

		if (isImagen(req.model)) {
			const parameters: Record<string, unknown> = { sampleCount: Math.max(1, Math.min(req.count ?? 1, 4)) };
			if (req.aspectRatio) parameters.aspectRatio = req.aspectRatio;
			const r = await json<{ predictions?: { bytesBase64Encoded?: string; mimeType?: string }[] }>(await post(`models/${req.model}:predict`, { instances: [{ prompt: req.prompt }], parameters }));
			const done: MediaAsset[] = (r.predictions ?? []).filter((x) => x.bytesBase64Encoded).map((x) => ({ mimeType: x.mimeType ?? "image/png", data: Buffer.from(x.bytesBase64Encoded!, "base64") }));
			if (!done.length) throw new Error("Imagen 没有返回图片（可能被安全策略拦截）");
			return { done };
		}

		const parts: Part[] = [{ text: req.prompt }];
		for (const img of req.images ?? []) parts.push({ inlineData: { mimeType: img.mimeType, data: img.data } });
		const body: Record<string, unknown> = { contents: [{ role: "user", parts }], generationConfig: { responseModalities: ["TEXT", "IMAGE"] } };
		if (req.aspectRatio) (body.generationConfig as Record<string, unknown>).imageConfig = { aspectRatio: req.aspectRatio };
		const r = await json<{ candidates?: { content?: { parts?: Part[] } }[]; promptFeedback?: { blockReason?: string } }>(await post(`models/${req.model}:generateContent`, body));
		const done: MediaAsset[] = [];
		for (const part of r.candidates?.[0]?.content?.parts ?? []) {
			const inline = part.inlineData ?? (part.inline_data ? { mimeType: part.inline_data.mime_type, data: part.inline_data.data } : undefined);
			if (inline?.data) done.push({ mimeType: inline.mimeType ?? "image/png", data: Buffer.from(inline.data, "base64") });
		}
		if (!done.length) throw new Error(r.promptFeedback?.blockReason ? `内容审核未通过：${r.promptFeedback.blockReason}` : "模型没有返回图片");
		return { done };
	},
	async poll(taskId: string, p: Resolved, signal): Promise<TaskState> {
		const op = await json<Operation>(await p.fetchImpl(join(p.baseUrl, taskId), { headers: p.headers, signal }));
		if (!op.done) return { status: "running" };
		if (op.error) return { status: "failed", reason: op.error.message ?? "视频生成失败" };
		const samples = op.response?.generateVideoResponse?.generatedSamples ?? op.response?.generatedVideos ?? [];
		const uri = samples[0]?.video?.uri;
		if (!uri) {
			const why = op.response?.generateVideoResponse?.raiMediaFilteredReasons?.[0];
			return { status: "failed", reason: why ? `内容审核未通过：${why}` : "没有返回视频" };
		}
		// The result link needs the same key.
		const res = await p.fetchImpl(uri, { headers: p.headers, signal });
		if (!res.ok) throw await failure(res);
		return { status: "done", assets: [{ mimeType: "video/mp4", data: Buffer.from(await res.arrayBuffer()) }] };
	},
};
