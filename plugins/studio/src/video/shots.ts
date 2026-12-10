import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { inWork, loadComic } from "../comic/model.ts";
import { type MediaCall, NO_TEXT } from "../comic/render.ts";
import { type VideoProject, type VideoShot, findShot, loadVideo, updateVideo, videoDir } from "./model.ts";

export interface ShotDeps {
	dir: string;
	media: MediaCall;
	signal?: AbortSignal;
}

const sizeFor = (a: VideoProject["aspect"]) => (a === "9:16" ? { aspectRatio: "9:16", size: "1024x1536" } : a === "1:1" ? { aspectRatio: "1:1", size: "1024x1024" } : { aspectRatio: "16:9", size: "1536x1024" });

/** The words for a shot's first frame. */
export function framePrompt(v: VideoProject, shot: VideoShot, withRefs: boolean): string {
	const who = shot.characters.map((n) => v.cast.find((c) => c.name === n)).filter((c): c is NonNullable<typeof c> => !!c).map((c) => `${c.name}（${c.appearance || "外貌见参考图"}）`);
	const scene = v.scenes.find((s) => s.id === shot.sceneId);
	return [
		`${v.style}。`,
		scene ? `场景：${[scene.location, scene.time, scene.atmosphere].filter(Boolean).join("，")}。` : "",
		`${shot.shotType}镜头，${shot.action}。`,
		who.length ? `出场人物：${who.join("；")}。` : "",
		withRefs ? "人物的脸、发型和服装必须与参考图保持一致。" : "",
		`${NO_TEXT}。`,
	]
		.filter(Boolean)
		.join("");
}

/** The words for the moving picture: what happens, how the camera moves, and the mood. */
export function videoPrompt(v: VideoProject, shot: VideoShot): string {
	const scene = v.scenes.find((s) => s.id === shot.sceneId);
	return [
		`${shot.action}。`,
		`镜头运动：${shot.camera}。`,
		`景别：${shot.shotType}。`,
		scene ? `场景：${[scene.location, scene.time].filter(Boolean).join("，")}。` : "",
		scene?.atmosphere ? `氛围：${scene.atmosphere}。` : "",
		`风格：${v.style}。`,
		"画面里不要出现文字和字幕。",
	]
		.filter(Boolean)
		.join("");
}

/** Reference pictures: the comic's accepted character sheets, matched by name. */
async function refsFor(d: ShotDeps, shot: VideoShot): Promise<string[]> {
	const comic = await loadComic(d.dir);
	return shot.characters
		.map((n) => comic.characters.find((c) => c.name === n && c.locked && c.refPath))
		.filter((c): c is NonNullable<typeof c> => !!c)
		.map((c) => join(d.dir, c.refPath!));
}

async function canEdit(media: MediaCall, model: string | undefined): Promise<boolean> {
	try {
		return ((await media("capabilities", { model })) as { edit?: boolean }).edit === true;
	} catch {
		return false;
	}
}

export async function renderFrame(d: ShotDeps, shotId: string): Promise<{ path: string; warning?: string }> {
	const v = await loadVideo(d.dir);
	const shot = findShot(v, shotId);
	if (!shot) throw new Error("镜头不存在");
	const refs = await refsFor(d, shot);
	let warning: string | undefined;
	let used: string[] = [];
	if (refs.length) {
		if (await canEdit(d.media, v.imageModel)) used = refs;
		else warning = "当前图片模型不支持参考图，人物可能前后不一致";
	}
	d.signal?.throwIfAborted();
	try {
		const r = (await d.media("generate", { prompt: framePrompt(v, shot, used.length > 0), model: v.imageModel, ...sizeFor(v.aspect), count: 1, saveDir: join(videoDir(d.dir), "frames"), ...(used.length ? { imagePaths: used } : {}) })) as { files: { path: string }[] };
		const file = r.files[0];
		if (!file) throw new Error("没有生成出图片");
		const path = inWork(d.dir, file.path);
		await updateVideo(d.dir, (x) => {
			const s = findShot(x, shotId);
			if (s) {
				s.framePath = path;
				// A new picture has to be accepted again.
				s.frameStatus = "done";
				s.frameError = undefined;
			}
		});
		return { path, warning };
	} catch (err) {
		if (!d.signal?.aborted)
			await updateVideo(d.dir, (x) => {
				const s = findShot(x, shotId);
				if (s) {
					s.frameStatus = "failed";
					s.frameError = err instanceof Error ? err.message : String(err);
				}
			});
		throw err;
	}
}

interface MediaJobInfo {
	status: "running" | "done" | "failed" | "cancelled";
	files: { path: string }[];
	error?: string;
}

const POLL_MS = 5000;

async function waitMedia(d: ShotDeps, id: string, pollMs: number): Promise<MediaJobInfo> {
	for (;;) {
		if (d.signal?.aborted) {
			await d.media("job.cancel", { id }).catch(() => undefined);
			throw d.signal.reason ?? new Error("已取消");
		}
		const r = (await d.media("job.get", { id })) as { job?: MediaJobInfo };
		if (!r.job) throw new Error("视频任务丢失");
		if (r.job.status !== "running") return r.job;
		await new Promise((res) => setTimeout(res, pollMs));
	}
}

/**
 * Makes the shot's video. A first frame, when there is one, must be accepted first. If a media job for this shot is
 * already on record (the app restarted while it ran) it is waited for instead of starting - and paying for - a second.
 */
export async function renderShotVideo(d: ShotDeps, shotId: string, o: { confirmed: boolean; pollMs?: number }): Promise<{ path: string }> {
	let v = await loadVideo(d.dir);
	let shot = findShot(v, shotId);
	if (!shot) throw new Error("镜头不存在");
	if (shot.framePath && shot.frameStatus !== "approved") throw new Error("先确认这个镜头的首帧，再生成视频");
	const pollMs = o.pollMs ?? POLL_MS;
	let mediaJob = shot.mediaJob;
	if (mediaJob) {
		const known = ((await d.media("job.get", { id: mediaJob }).catch(() => ({ job: undefined }))) as { job?: MediaJobInfo }).job;
		if (!known || known.status === "failed" || known.status === "cancelled") mediaJob = undefined;
	}
	if (!mediaJob) {
		const sub = (await d.media("video.submit", {
			prompt: videoPrompt(v, shot),
			model: v.videoModel,
			duration: shot.duration,
			aspectRatio: v.aspect,
			saveDir: join(videoDir(d.dir), "shots"),
			...(shot.framePath ? { imagePaths: [join(d.dir, shot.framePath)] } : {}),
			confirmed: o.confirmed,
		})) as { job?: { id: string }; needsConfirmation?: unknown };
		if (sub.needsConfirmation || !sub.job) throw new Error("需要先确认费用，再生成视频");
		mediaJob = sub.job.id;
		await updateVideo(d.dir, (x) => {
			const s = findShot(x, shotId);
			if (s) {
				s.mediaJob = mediaJob;
				s.videoStatus = "running";
				s.videoError = undefined;
			}
		});
	} else {
		await updateVideo(d.dir, (x) => {
			const s = findShot(x, shotId);
			if (s) s.videoStatus = "running";
		});
	}
	let info: MediaJobInfo;
	try {
		info = await waitMedia(d, mediaJob, pollMs);
	} catch (err) {
		// An abort leaves the shot as it was; the media job is cancelled and forgotten.
		await updateVideo(d.dir, (x) => {
			const s = findShot(x, shotId);
			if (s) {
				s.videoStatus = s.videoPath ? "done" : "empty";
				s.mediaJob = undefined;
			}
		});
		throw err;
	}
	v = await loadVideo(d.dir);
	shot = findShot(v, shotId)!;
	if (info.status !== "done" || !info.files[0]) {
		await updateVideo(d.dir, (x) => {
			const s = findShot(x, shotId);
			if (s) {
				s.videoStatus = "failed";
				s.videoError = info.error ?? "视频生成失败";
				s.mediaJob = undefined;
			}
		});
		throw new Error(info.error ?? "视频生成失败");
	}
	const path = inWork(d.dir, info.files[0].path);
	await updateVideo(d.dir, (x) => {
		const s = findShot(x, shotId);
		if (s) {
			s.videoPath = path;
			s.videoStatus = "done";
			s.videoError = undefined;
			s.mediaJob = undefined;
		}
	});
	return { path };
}

/** Speech for a shot's dialogue, saved under video/audio/. A shot without dialogue gets none. */
export async function renderVoice(d: ShotDeps, shotId: string, voice: (text: string, engine: string) => Promise<{ audio: string; mimeType: string }>): Promise<{ path?: string }> {
	const v = await loadVideo(d.dir);
	const shot = findShot(v, shotId);
	if (!shot) throw new Error("镜头不存在");
	if (v.voice.engine === "off") return {};
	const text = shot.dialogue.map((l) => l.text).join(" ");
	if (!text.trim()) return {};
	try {
		const out = await voice(text, v.voice.engine);
		const ext = out.mimeType.includes("mpeg") ? "mp3" : out.mimeType.includes("wav") ? "wav" : out.mimeType.includes("ogg") ? "ogg" : "mp3";
		const dir = join(videoDir(d.dir), "audio");
		await mkdir(dir, { recursive: true });
		const file = join(dir, `${String(shot.number).padStart(3, "0")}-${shot.id}.${ext}`);
		await writeFile(file, Buffer.from(out.audio, "base64"));
		const path = inWork(d.dir, file);
		await updateVideo(d.dir, (x) => {
			const s = findShot(x, shotId);
			if (s) {
				s.audioPath = path;
				s.audioError = undefined;
			}
		});
		return { path };
	} catch (err) {
		await updateVideo(d.dir, (x) => {
			const s = findShot(x, shotId);
			if (s) s.audioError = err instanceof Error ? err.message : String(err);
		});
		throw err;
	}
}
