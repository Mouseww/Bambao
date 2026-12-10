import { json } from "../http.ts";
import type { MediaAdapter, MediaAsset, MediaRequest, Resolved, TaskState } from "../types.ts";

export const falNative = (key: string): Record<string, string> => ({ Authorization: `Key ${key}` });

interface Queued {
	request_id?: string;
	status_url?: string;
	response_url?: string;
	cancel_url?: string;
}

interface Status {
	status?: string;
	error?: string;
}

interface Result {
	images?: { url?: string; content_type?: string }[];
	image?: { url?: string; content_type?: string };
	video?: { url?: string; content_type?: string };
	detail?: unknown;
}

const dataUrl = (img: { mimeType: string; data: string }) => `data:${img.mimeType};base64,${img.data}`;

export const fal: MediaAdapter = {
	protocol: "fal",
	async submit(req: MediaRequest, p: Resolved, signal) {
		const body: Record<string, unknown> = { prompt: req.prompt };
		if (req.aspectRatio) body.aspect_ratio = req.aspectRatio;
		if (req.kind === "image" && req.count) body.num_images = Math.max(1, Math.min(req.count, 4));
		if (req.kind === "video" && req.duration) body.duration = String(req.duration);
		const first = req.images?.[0];
		if (first) body.image_url = dataUrl(first);
		const q = await json<Queued>(await p.fetchImpl(`${p.baseUrl}/${req.model.replace(/^\/+/, "")}`, { method: "POST", headers: { ...p.headers, "Content-Type": "application/json" }, body: JSON.stringify(body), signal }));
		if (!q.status_url || !q.response_url) throw new Error("fal 没有返回任务地址");
		return { taskId: JSON.stringify({ s: q.status_url, r: q.response_url, c: q.cancel_url }) };
	},
	async poll(taskId: string, p: Resolved, signal): Promise<TaskState> {
		const t = JSON.parse(taskId) as { s: string; r: string };
		const st = await json<Status>(await p.fetchImpl(t.s, { headers: p.headers, signal }));
		const s = (st.status ?? "").toUpperCase();
		if (s === "IN_QUEUE") return { status: "queued" };
		if (s !== "COMPLETED") return st.error ? { status: "failed", reason: st.error } : { status: "running" };
		const res = await p.fetchImpl(t.r, { headers: p.headers, signal });
		if (!res.ok) {
			let reason = `HTTP ${res.status}`;
			try {
				const j = (await res.json()) as Result;
				reason = typeof j.detail === "string" ? j.detail : JSON.stringify(j.detail ?? j).slice(0, 300);
			} catch {
				// keep the status
			}
			return { status: "failed", reason };
		}
		const r = (await res.json()) as Result;
		const found: MediaAsset[] = [];
		for (const im of r.images ?? []) if (im.url) found.push({ mimeType: im.content_type ?? "image/png", url: im.url });
		if (r.image?.url) found.push({ mimeType: r.image.content_type ?? "image/png", url: r.image.url });
		if (r.video?.url) found.push({ mimeType: r.video.content_type ?? "video/mp4", url: r.video.url });
		return found.length ? { status: "done", assets: found } : { status: "failed", reason: "没有返回结果" };
	},
	async cancel(taskId: string, p: Resolved, signal) {
		const t = JSON.parse(taskId) as { c?: string };
		if (t.c) await p.fetchImpl(t.c, { method: "PUT", headers: p.headers, signal }).catch(() => undefined);
	},
};
