import { failure, join, json, toBlob } from "../http.ts";
import type { MediaAdapter, MediaRequest, Resolved, TaskState } from "../types.ts";

interface VideoJob {
	id?: string;
	status?: string;
	error?: { message?: string } | string;
}

const reason = (j: VideoJob): string => (typeof j.error === "string" ? j.error : (j.error?.message ?? "视频生成失败"));

export const openaiVideos: MediaAdapter = {
	protocol: "openai-videos",
	async submit(req: MediaRequest, p: Resolved, signal) {
		let res: Response;
		const first = req.images?.[0];
		if (first) {
			const form = new FormData();
			form.set("model", req.model);
			form.set("prompt", req.prompt);
			if (req.duration) form.set("seconds", String(req.duration));
			if (req.size) form.set("size", req.size);
			form.set("input_reference", toBlob(first.data, first.mimeType), `first.${first.mimeType.includes("jpeg") ? "jpg" : "png"}`);
			res = await p.fetchImpl(join(p.baseUrl, "videos"), { method: "POST", headers: p.headers, body: form, signal });
		} else {
			const body: Record<string, unknown> = { model: req.model, prompt: req.prompt };
			if (req.duration) body.seconds = String(req.duration);
			if (req.size) body.size = req.size;
			res = await p.fetchImpl(join(p.baseUrl, "videos"), { method: "POST", headers: { ...p.headers, "Content-Type": "application/json" }, body: JSON.stringify(body), signal });
		}
		const j = await json<VideoJob>(res);
		if (!j.id) throw new Error("网关没有返回视频任务号");
		return { taskId: j.id };
	},
	async poll(taskId: string, p: Resolved, signal): Promise<TaskState> {
		const j = await json<VideoJob>(await p.fetchImpl(join(p.baseUrl, `videos/${encodeURIComponent(taskId)}`), { headers: p.headers, signal }));
		const s = (j.status ?? "").toLowerCase();
		if (s === "failed" || s === "cancelled" || s === "canceled") return { status: "failed", reason: reason(j) };
		if (s !== "completed" && s !== "succeeded") return { status: s === "queued" ? "queued" : "running" };
		const res = await p.fetchImpl(join(p.baseUrl, `videos/${encodeURIComponent(taskId)}/content`), { headers: p.headers, signal });
		if (!res.ok) throw await failure(res);
		return { status: "done", assets: [{ mimeType: "video/mp4", data: Buffer.from(await res.arrayBuffer()) }] };
	},
	async cancel(taskId: string, p: Resolved, signal) {
		await p.fetchImpl(join(p.baseUrl, `videos/${encodeURIComponent(taskId)}`), { method: "DELETE", headers: p.headers, signal }).catch(() => undefined);
	},
};
