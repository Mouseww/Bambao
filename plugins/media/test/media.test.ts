import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NeedsConfirmation } from "../src/service.ts";
import { PNG_B64, fakeServer, newService, provider, sendJson } from "./helpers.ts";

let dir: string;
let out: string;
const closers: (() => Promise<void>)[] = [];
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "media-"));
	out = join(dir, "generated");
});
afterEach(async () => {
	for (const c of closers.splice(0)) await c();
	rmSync(dir, { recursive: true, force: true });
});
const serve = async (h: Parameters<typeof fakeServer>[0]) => {
	const s = await fakeServer(h);
	closers.push(s.close);
	return s;
};

describe("providers", () => {
	it("masks the key for clients and keeps it when the masked value comes back", async () => {
		const svc = newService(dir);
		await svc.saveProvider(provider({ baseUrl: "http://x", protocol: "openai-images", models: [{ id: "m", kind: "image", caps: {} }] }));
		const listed = await svc.listProviders();
		expect(listed[0]?.apiKey).toBe("sk-…1234");
		await svc.saveProvider({ ...listed[0]!, name: "Renamed" });
		const raw = JSON.parse(readFileSync(join(dir, "providers.json"), "utf8")) as { providers: { apiKey: string; name: string }[] };
		expect(raw.providers[0]).toMatchObject({ apiKey: "sk-test-key-1234", name: "Renamed" });
	});
	it("rejects a bad id, protocol and url", async () => {
		const svc = newService(dir);
		await expect(svc.saveProvider(provider({ id: "../x", baseUrl: "http://x", protocol: "fal" }))).rejects.toThrow("id");
		await expect(svc.saveProvider(provider({ baseUrl: "ftp://x", protocol: "fal" }))).rejects.toThrow("http");
		await expect(svc.saveProvider(provider({ baseUrl: "http://x", protocol: "nope" as never }))).rejects.toThrow("协议");
	});
	it("explains where to configure when nothing is set up", async () => {
		await expect(newService(dir).generateImage({ kind: "image", prompt: "a" }, { saveDir: out })).rejects.toThrow("设置");
	});
});

describe("openai-images", () => {
	it("draws from a prompt, sends the bearer key and saves the file", async () => {
		const s = await serve((_r, res) => sendJson(res, { data: [{ b64_json: PNG_B64 }] }));
		const svc = newService(dir);
		await svc.saveProvider(provider({ baseUrl: `${s.url}/v1`, protocol: "openai-images", models: [{ id: "gpt-image-1", kind: "image", caps: {} }] }));
		const r = await svc.generateImage({ kind: "image", prompt: "a red fox", size: "1024x1024" }, { saveDir: out });
		expect(r.files).toHaveLength(1);
		expect(readFileSync(r.files[0]!.path).toString()).toBe("fake-png-bytes");
		expect(r.files[0]!.path).toMatch(/a-red-fox\.png$/);
		expect(s.seen[0]).toMatchObject({ method: "POST", url: "/v1/images/generations" });
		expect(s.seen[0]!.headers.authorization).toBe("Bearer sk-test-key-1234");
		expect(JSON.parse(s.seen[0]!.body.toString())).toMatchObject({ model: "gpt-image-1", prompt: "a red fox", n: 1, size: "1024x1024" });
	});

	it("downloads a result url right away", async () => {
		const s = await serve((r, res) => {
			if (r.url === "/img") {
				res.writeHead(200, { "Content-Type": "image/jpeg" });
				res.end("jpeg-bytes");
			} else sendJson(res, { data: [{ url: `http://${r.headers.host}/img` }] });
		});
		const svc = newService(dir);
		await svc.saveProvider(provider({ baseUrl: s.url, protocol: "openai-images", models: [{ id: "m", kind: "image", caps: {} }] }));
		const r = await svc.generateImage({ kind: "image", prompt: "x" }, { saveDir: out });
		expect(r.files[0]!.path.endsWith(".jpg")).toBe(true);
		expect(readFileSync(r.files[0]!.path).toString()).toBe("jpeg-bytes");
	});

	it("edits with reference pictures through a multipart request", async () => {
		const s = await serve((_r, res) => sendJson(res, { data: [{ b64_json: PNG_B64 }] }));
		const svc = newService(dir);
		await svc.saveProvider(provider({ baseUrl: s.url, protocol: "openai-images", models: [{ id: "m", kind: "image", caps: { edit: true } }] }));
		await svc.generateImage({ kind: "image", prompt: "make it blue", images: [{ mimeType: "image/png", data: PNG_B64 }] }, { saveDir: out });
		expect(s.seen[0]!.url).toBe("/images/edits");
		expect(String(s.seen[0]!.headers["content-type"])).toContain("multipart/form-data");
		expect(s.seen[0]!.body.toString()).toContain("make it blue");
	});

	it("turns vendor errors into readable reasons without leaking the key", async () => {
		let status = 400;
		let message = "Your request was rejected by the safety system";
		const s = await serve((_r, res) => sendJson(res, { error: { message } }, status));
		const svc = newService(dir);
		await svc.saveProvider(provider({ baseUrl: s.url, protocol: "openai-images", models: [{ id: "m", kind: "image", caps: {} }] }));
		await expect(svc.generateImage({ kind: "image", prompt: "x" }, { saveDir: out })).rejects.toThrow("内容审核未通过");
		status = 401;
		message = "bad key";
		await expect(svc.generateImage({ kind: "image", prompt: "x" }, { saveDir: out })).rejects.toThrow("密钥无效");
		status = 429;
		await expect(svc.generateImage({ kind: "image", prompt: "x" }, { saveDir: out })).rejects.toThrow("额度不足");
		const err = await svc.generateImage({ kind: "image", prompt: "x" }, { saveDir: out }).catch((e: Error) => e.message);
		expect(err).not.toContain("sk-test");
	});

	it("never overwrites an existing file", async () => {
		const s = await serve((_r, res) => sendJson(res, { data: [{ b64_json: PNG_B64 }] }));
		const svc = newService(dir, { now: () => 1_700_000_000_000 });
		await svc.saveProvider(provider({ baseUrl: s.url, protocol: "openai-images", models: [{ id: "m", kind: "image", caps: {} }] }));
		const a = await svc.generateImage({ kind: "image", prompt: "same" }, { saveDir: out });
		const b = await svc.generateImage({ kind: "image", prompt: "same" }, { saveDir: out });
		expect(a.files[0]!.path).not.toBe(b.files[0]!.path);
		expect(existsSync(a.files[0]!.path) && existsSync(b.files[0]!.path)).toBe(true);
	});
});

describe("limits", () => {
	const setup = async (price?: { unit: "image" | "second"; amount: number; currency: string }) => {
		const s = await serve((_r, res) => sendJson(res, { data: [{ b64_json: PNG_B64 }] }));
		let now = new Date("2026-12-10T10:00:00").getTime();
		const svc = newService(dir, { now: () => now });
		await svc.saveProvider(provider({ baseUrl: s.url, protocol: "openai-images", models: [{ id: "m", kind: "image", caps: {}, price }] }));
		return { svc, s, tick: (ms: number) => (now += ms) };
	};
	it("stops at the daily count and starts again the next day", async () => {
		const { svc, tick } = await setup();
		await svc.saveSettings({ dailyCountLimit: 2 });
		await svc.generateImage({ kind: "image", prompt: "a" }, { saveDir: out });
		await svc.generateImage({ kind: "image", prompt: "b" }, { saveDir: out });
		await expect(svc.generateImage({ kind: "image", prompt: "c" }, { saveDir: out })).rejects.toThrow("次数上限");
		tick(24 * 3600 * 1000);
		await svc.generateImage({ kind: "image", prompt: "d" }, { saveDir: out });
		expect((await svc.usageToday()).count).toBe(1);
	});
	it("refuses a call that would pass the daily spend limit, and does not charge the refused call", async () => {
		const { svc, s } = await setup({ unit: "image", amount: 4, currency: "CNY" });
		await svc.saveSettings({ dailyLimit: 10 });
		await svc.generateImage({ kind: "image", prompt: "a", count: 2 }, { saveDir: out });
		expect((await svc.usageToday()).spent).toBe(8);
		await expect(svc.generateImage({ kind: "image", prompt: "b" }, { saveDir: out })).rejects.toThrow("费用上限");
		expect(s.seen).toHaveLength(1);
		expect((await svc.usageToday()).spent).toBe(8);
	});
});

describe("async image vendors", () => {
	it("fal: queues, polls and downloads", async () => {
		let polls = 0;
		const s = await serve((r, res) => {
			const host = r.headers.host;
			if (r.method === "POST" && r.url === "/fal-ai/flux/dev") return sendJson(res, { request_id: "r1", status_url: `http://${host}/status`, response_url: `http://${host}/result` });
			if (r.url === "/status") return sendJson(res, { status: ++polls < 3 ? "IN_PROGRESS" : "COMPLETED" });
			if (r.url === "/result") return sendJson(res, { images: [{ url: `http://${host}/file.png`, content_type: "image/png" }] });
			res.writeHead(200, { "Content-Type": "image/png" });
			res.end("fal-bytes");
		});
		const svc = newService(dir);
		await svc.saveProvider(provider({ baseUrl: s.url, protocol: "fal", models: [{ id: "fal-ai/flux/dev", kind: "image", caps: {} }] }));
		const r = await svc.generateImage({ kind: "image", prompt: "fal test" }, { saveDir: out });
		expect(polls).toBe(3);
		expect(readFileSync(r.files[0]!.path).toString()).toBe("fal-bytes");
		expect(s.seen[0]!.headers.authorization).toBe("Key sk-test-key-1234");
	});
});

describe("gemini images", () => {
	it("generateContent returns inline image data", async () => {
		const s = await serve((_r, res) => sendJson(res, { candidates: [{ content: { parts: [{ text: "ok" }, { inlineData: { mimeType: "image/png", data: PNG_B64 } }] } }] }));
		const svc = newService(dir);
		await svc.saveProvider(provider({ baseUrl: s.url, protocol: "gemini", models: [{ id: "gemini-2.5-flash-image", kind: "image", caps: {} }] }));
		const r = await svc.generateImage({ kind: "image", prompt: "cat", images: [{ mimeType: "image/png", data: PNG_B64 }] }, { saveDir: out });
		expect(r.files).toHaveLength(1);
		expect(s.seen[0]!.url).toBe("/models/gemini-2.5-flash-image:generateContent");
		expect(s.seen[0]!.headers["x-goog-api-key"]).toBe("sk-test-key-1234");
		expect(JSON.parse(s.seen[0]!.body.toString()).contents[0].parts[1].inlineData.data).toBe(PNG_B64);
	});
	it("imagen uses :predict", async () => {
		const s = await serve((_r, res) => sendJson(res, { predictions: [{ bytesBase64Encoded: PNG_B64, mimeType: "image/png" }] }));
		const svc = newService(dir);
		await svc.saveProvider(provider({ baseUrl: s.url, protocol: "gemini", models: [{ id: "imagen-4.0-generate-001", kind: "image", caps: {} }] }));
		await svc.generateImage({ kind: "image", prompt: "cat", count: 1 }, { saveDir: out });
		expect(s.seen[0]!.url).toBe("/models/imagen-4.0-generate-001:predict");
	});
	it("explains a blocked prompt", async () => {
		const s = await serve((_r, res) => sendJson(res, { promptFeedback: { blockReason: "SAFETY" } }));
		const svc = newService(dir);
		await svc.saveProvider(provider({ baseUrl: s.url, protocol: "gemini", models: [{ id: "g", kind: "image", caps: {} }] }));
		await expect(svc.generateImage({ kind: "image", prompt: "x" }, { saveDir: out })).rejects.toThrow("SAFETY");
	});
});

describe("video", () => {
	const setupVideo = async (handler: Parameters<typeof fakeServer>[0], protocol: "openai-videos" | "gemini" | "fal" = "openai-videos", modelId = "sora-2") => {
		const s = await serve(handler);
		const svc = newService(dir);
		await svc.saveProvider(provider({ baseUrl: s.url, protocol, models: [{ id: modelId, kind: "video", caps: { imageToVideo: true }, price: { unit: "second", amount: 1.5, currency: "CNY" } }] }));
		return { svc, s };
	};

	it("asks for confirmation with the estimate before spending, then runs", async () => {
		let polls = 0;
		const { svc, s } = await setupVideo((r, res) => {
			if (r.method === "POST") return sendJson(res, { id: "vid_1", status: "queued" });
			if (r.url === "/videos/vid_1") return sendJson(res, { id: "vid_1", status: ++polls < 2 ? "in_progress" : "completed" });
			res.writeHead(200, { "Content-Type": "video/mp4" });
			res.end("mp4-bytes");
		});
		const err = await svc.submitVideo({ kind: "video", prompt: "a wave", duration: 8 }, { saveDir: out }).catch((e: unknown) => e);
		expect(err).toBeInstanceOf(NeedsConfirmation);
		expect((err as NeedsConfirmation).info).toMatchObject({ model: "p1/sora-2", seconds: 8, estimate: { amount: 12, currency: "CNY" } });
		expect(s.seen).toHaveLength(0);
		const job = await svc.submitVideo({ kind: "video", prompt: "a wave", duration: 8 }, { saveDir: out, confirmed: true });
		expect(job.status).toBe("running");
		const done = await svc.waitJob(job.id, { timeoutMs: 5000 });
		expect(done?.status).toBe("done");
		expect(readFileSync(done!.files[0]!.path).toString()).toBe("mp4-bytes");
		expect(done!.files[0]!.path.endsWith(".mp4")).toBe(true);
		expect((await svc.usageToday()).spent).toBe(12);
	});

	it("skips the question for a model marked 'don't ask again', or when confirmation is off", async () => {
		const { svc } = await setupVideo((_r, res) => sendJson(res, { id: "v", status: "queued" }));
		await svc.saveSettings({ noAsk: ["p1/sora-2"] });
		expect((await svc.submitVideo({ kind: "video", prompt: "a" }, { saveDir: out })).status).toBe("running");
		await svc.saveSettings({ noAsk: [], confirmVideo: false });
		expect((await svc.submitVideo({ kind: "video", prompt: "b" }, { saveDir: out })).status).toBe("running");
	});

	it("refuses video in an unattended run", async () => {
		const { svc, s } = await setupVideo((_r, res) => sendJson(res, {}));
		await expect(svc.submitVideo({ kind: "video", prompt: "a" }, { saveDir: out, confirmed: true, unattended: true })).rejects.toThrow("无人值守");
		expect(s.seen).toHaveLength(0);
	});

	it("reports a failed job with the vendor's reason", async () => {
		const { svc } = await setupVideo((r, res) => (r.method === "POST" ? sendJson(res, { id: "v", status: "queued" }) : sendJson(res, { id: "v", status: "failed", error: { message: "moderation blocked" } })));
		const job = await svc.submitVideo({ kind: "video", prompt: "a" }, { saveDir: out, confirmed: true });
		const done = await svc.waitJob(job.id, { timeoutMs: 5000 });
		expect(done).toMatchObject({ status: "failed", error: "moderation blocked" });
	});

	it("keeps a running job through a network blip", async () => {
		let n = 0;
		const { svc } = await setupVideo((r, res) => {
			if (r.method === "POST") return sendJson(res, { id: "v", status: "queued" });
			if (++n === 1) return res.destroy();
			sendJson(res, { id: "v", status: "in_progress" });
		});
		const job = await svc.submitVideo({ kind: "video", prompt: "a" }, { saveDir: out, confirmed: true });
		expect((await svc.pollJob(job.id))?.status).toBe("running");
	});

	it("fails a job that runs past 30 minutes", async () => {
		let now = 1_700_000_000_000;
		const s = await serve((r, res) => (r.method === "POST" ? sendJson(res, { id: "v", status: "queued" }) : sendJson(res, { id: "v", status: "in_progress" })));
		const svc = newService(dir, { now: () => now });
		await svc.saveProvider(provider({ baseUrl: s.url, protocol: "openai-videos", models: [{ id: "m", kind: "video", caps: {} }] }));
		await svc.saveSettings({ confirmVideo: false });
		const job = await svc.submitVideo({ kind: "video", prompt: "a" }, { saveDir: out });
		now += 31 * 60_000;
		expect((await svc.pollJob(job.id))?.error).toContain("30 分钟");
	});

	it("survives a restart: a new service finishes the stored job", async () => {
		const s = await serve((r, res) => {
			if (r.method === "POST") return sendJson(res, { id: "v", status: "queued" });
			if (r.url === "/videos/v") return sendJson(res, { id: "v", status: "completed" });
			res.writeHead(200);
			res.end("late-mp4");
		});
		const a = newService(dir);
		await a.saveProvider(provider({ baseUrl: s.url, protocol: "openai-videos", models: [{ id: "m", kind: "video", caps: {} }] }));
		const job = await a.submitVideo({ kind: "video", prompt: "a" }, { saveDir: out, confirmed: true });
		const b = newService(dir);
		const done = await b.waitJob(job.id, { timeoutMs: 3000 });
		expect(done?.status).toBe("done");
	});

	it("gemini Veo: long-running operation then download with the key", async () => {
		let polls = 0;
		const { svc, s } = await setupVideo(
			(r, res) => {
				const host = r.headers.host;
				if (r.method === "POST") return sendJson(res, { name: "operations/abc" });
				if (r.url === "/operations/abc") return sendJson(res, ++polls < 2 ? { done: false } : { done: true, response: { generateVideoResponse: { generatedSamples: [{ video: { uri: `http://${host}/files/v1` } }] } } });
				expect(r.headers["x-goog-api-key"]).toBe("sk-test-key-1234");
				res.writeHead(200);
				res.end("veo-bytes");
			},
			"gemini",
			"veo-3.1-fast-generate-preview",
		);
		const job = await svc.submitVideo({ kind: "video", prompt: "a", duration: 6, aspectRatio: "16:9", images: [{ mimeType: "image/png", data: PNG_B64 }] }, { saveDir: out, confirmed: true });
		const done = await svc.waitJob(job.id, { timeoutMs: 5000 });
		expect(done?.status).toBe("done");
		const first = JSON.parse(s.seen[0]!.body.toString());
		expect(first.parameters).toMatchObject({ aspectRatio: "16:9", durationSeconds: 6 });
		expect(first.instances[0].image.bytesBase64Encoded).toBe(PNG_B64);
	});

	it("fal video: poll result then download", async () => {
		const { svc } = await setupVideo(
			(r, res) => {
				const host = r.headers.host;
				if (r.method === "POST") return sendJson(res, { request_id: "r", status_url: `http://${host}/st`, response_url: `http://${host}/rs` });
				if (r.url === "/st") return sendJson(res, { status: "COMPLETED" });
				if (r.url === "/rs") return sendJson(res, { video: { url: `http://${host}/f.mp4`, content_type: "video/mp4" } });
				res.writeHead(200, { "Content-Type": "video/mp4" });
				res.end("fal-video");
			},
			"fal",
			"fal-ai/kling-video/v2.1/standard/image-to-video",
		);
		const job = await svc.submitVideo({ kind: "video", prompt: "a", duration: 5 }, { saveDir: out, confirmed: true });
		const done = await svc.waitJob(job.id, { timeoutMs: 5000 });
		expect(readFileSync(done!.files[0]!.path).toString()).toBe("fal-video");
	});

	it("cancel marks the job and calls the vendor", async () => {
		const { svc, s } = await setupVideo((r, res) => (r.method === "POST" ? sendJson(res, { id: "v", status: "queued" }) : sendJson(res, {})));
		const job = await svc.submitVideo({ kind: "video", prompt: "a" }, { saveDir: out, confirmed: true });
		expect((await svc.cancelJob(job.id))?.status).toBe("cancelled");
		expect(s.seen.some((x) => x.method === "DELETE")).toBe(true);
	});
});
