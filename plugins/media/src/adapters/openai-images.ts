import { join, json, toBlob } from "../http.ts";
import type { MediaAdapter, MediaAsset, MediaRequest, Resolved } from "../types.ts";

interface ImagesResponse {
	data?: { b64_json?: string; url?: string }[];
}

function assets(r: ImagesResponse): MediaAsset[] {
	const out: MediaAsset[] = [];
	for (const d of r.data ?? []) {
		if (d.b64_json) out.push({ mimeType: "image/png", data: Buffer.from(d.b64_json, "base64") });
		else if (d.url) out.push({ mimeType: "image/png", url: d.url });
	}
	return out;
}

export const openaiImages: MediaAdapter = {
	protocol: "openai-images",
	async submit(req: MediaRequest, p: Resolved, signal) {
		const n = Math.max(1, Math.min(req.count ?? 1, 8));
		let res: Response;
		if (req.images?.length) {
			// Edit with reference pictures: multipart, one `image[]` part per picture.
			const form = new FormData();
			form.set("model", req.model);
			form.set("prompt", req.prompt);
			form.set("n", String(n));
			if (req.size) form.set("size", req.size);
			for (const [i, img] of req.images.entries()) form.append("image[]", toBlob(img.data, img.mimeType), `ref${i}.${img.mimeType.includes("jpeg") ? "jpg" : "png"}`);
			res = await p.fetchImpl(join(p.baseUrl, "images/edits"), { method: "POST", headers: p.headers, body: form, signal });
		} else {
			const body: Record<string, unknown> = { model: req.model, prompt: req.prompt, n };
			if (req.size) body.size = req.size;
			res = await p.fetchImpl(join(p.baseUrl, "images/generations"), { method: "POST", headers: { ...p.headers, "Content-Type": "application/json" }, body: JSON.stringify(body), signal });
		}
		const found = assets(await json<ImagesResponse>(res));
		if (!found.length) throw new Error("网关没有返回图片");
		return { done: found };
	},
};
