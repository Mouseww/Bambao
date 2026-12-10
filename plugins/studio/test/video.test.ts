import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { updateComic } from "../src/comic/model.ts";
import type { MediaCall } from "../src/comic/render.ts";
import { buildSrt, composeVideo, fitFilter, hasFfmpeg, srtTime } from "../src/video/compose.ts";
import { type VideoProject, type VideoShot, findShot, loadVideo, updateVideo } from "../src/video/model.ts";
import { CAMERAS, planShots, writeScript } from "../src/video/plan.ts";
import { framePrompt, renderFrame, renderShotVideo, renderVoice, videoPrompt } from "../src/video/shots.ts";

let dir: string;
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "video-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const scriptJson = JSON.stringify({
	title: "断轨",
	script: "场景一：舰桥。林澜盯着导航屏……",
	scenes: [{ title: "舰桥", location: "星舰舰桥", time: "夜", atmosphere: "紧张" }],
	cast: [{ name: "林澜", appearance: "短发女舰长，深蓝制服" }],
});
const shotsJson = JSON.stringify([
	{ scene: "舰桥", title: "断轨", shotType: "远景", camera: "推镜头", action: "舷窗外星轨断裂", characters: [], dialogue: [], duration: 6 },
	{ scene: "舰桥", title: "回头", shotType: "特写", camera: "不存在的运镜", action: "林澜转头", characters: ["林澜", "陆砚"], dialogue: [{ speaker: "林澜", text: "信标呢？" }], duration: 99 },
	{ scene: "没有这个场景", title: "空", shotType: "怪景别", camera: "固定镜头", action: "x", characters: [], dialogue: [], duration: "abc" },
	{ title: "没画面", action: "" },
]);
const llm = (script = scriptJson, shots = shotsJson) => async (r: { system: string }) => (r.system.includes("编剧") ? script : shots);

describe("script and shots", () => {
	it("writes the script, scenes and cast; keeps cast the user described", async () => {
		await updateVideo(dir, (v) => void (v.cast = [{ name: "林澜", appearance: "我写的外貌" }]));
		const r = await writeScript({ dir, llm: llm() }, { text: "故事", seconds: 45, source: { type: "chapter", chapter: 3 } });
		expect(r).toEqual({ scenes: 1, cast: 1 });
		const v = await loadVideo(dir);
		expect(v).toMatchObject({ title: "断轨", targetSeconds: 45, source: { type: "chapter", chapter: 3 } });
		expect(v.cast).toEqual([{ name: "林澜", appearance: "我写的外貌" }]);
		expect(v.shots).toEqual([]);
	});
	it("refuses an unreadable script", async () => {
		await expect(writeScript({ dir, llm: async () => "写不出" }, { text: "x", seconds: 30 })).rejects.toThrow("剧本");
	});
	it("splits into shots, repairing camera, shot type and length, and adds unknown people to the cast", async () => {
		await writeScript({ dir, llm: llm() }, { text: "x", seconds: 60 });
		const r = await planShots({ dir, llm: llm() }, {});
		expect(r.shots).toBe(3);
		const v = await loadVideo(dir);
		expect(v.shots.map((s) => [s.number, s.camera, s.shotType, s.duration])).toEqual([[1, "推镜头", "远景", 6], [2, "固定镜头", "特写", 10], [3, "固定镜头", "中景", 5]]);
		expect(v.shots[0]!.sceneId).toBe(v.scenes[0]!.id);
		expect(v.shots[1]!.sceneId).toBe(v.scenes[0]!.id);
		expect(v.shots[2]!.sceneId).toBeUndefined();
		expect(v.cast.map((c) => c.name)).toEqual(["林澜", "陆砚"]);
		expect(CAMERAS).toContain("推镜头");
	});
	it("needs a script first, and an unusable shot list changes nothing", async () => {
		await expect(planShots({ dir, llm: llm() }, {})).rejects.toThrow("剧本");
		await writeScript({ dir, llm: llm() }, { text: "x", seconds: 60 });
		await planShots({ dir, llm: llm() }, {});
		await expect(planShots({ dir, llm: llm(scriptJson, "[]") }, {})).rejects.toThrow("镜头");
		expect((await loadVideo(dir)).shots).toHaveLength(3);
	});
});

const calls: { method: string; params: Record<string, unknown> }[] = [];
type Media = { edit?: boolean; jobs?: Record<string, { status: string; files: { path: string }[]; error?: string }>; submit?: unknown };
function media(o: Media = {}): MediaCall {
	calls.length = 0;
	return async (method, params) => {
		calls.push({ method, params });
		if (method === "capabilities") return { edit: o.edit ?? true };
		if (method === "generate") {
			const out = join(String(params.saveDir), "f.png");
			mkdirSync(String(params.saveDir), { recursive: true });
			writeFileSync(out, "png");
			return { files: [{ path: out }] };
		}
		if (method === "video.submit") return o.submit ?? { job: { id: "mj1" } };
		if (method === "job.get") return { job: o.jobs?.[String(params.id)] };
		if (method === "job.cancel") return { job: undefined };
		throw new Error(`unexpected ${method}`);
	};
}

async function ready(): Promise<VideoProject> {
	await writeScript({ dir, llm: llm() }, { text: "x", seconds: 60 });
	await planShots({ dir, llm: llm() }, {});
	return loadVideo(dir);
}

describe("prompts", () => {
	it("frame prompt carries style, scene, people and the no-text rule", async () => {
		const v = await ready();
		const p = framePrompt(v, v.shots[1]!, true);
		expect(p).toContain(v.style);
		expect(p).toContain("星舰舰桥");
		expect(p).toContain("特写镜头，林澜转头");
		expect(p).toContain("短发女舰长");
		expect(p).toContain("参考图保持一致");
		expect(p).toContain("不要出现任何文字");
	});
	it("video prompt names the camera move and mood", async () => {
		const v = await ready();
		const p = videoPrompt(v, v.shots[0]!);
		expect(p).toContain("镜头运动：推镜头");
		expect(p).toContain("氛围：紧张");
	});
});

describe("first frames", () => {
	it("uses the comic's accepted character sheets as references when the model can edit", async () => {
		const v = await ready();
		await updateComic(dir, (c) => void c.characters.push({ id: "c1", name: "林澜", appearance: "", refPath: "comic/characters/lin.png", locked: true }, { id: "c2", name: "陆砚", appearance: "", refPath: "comic/characters/lu.png", locked: false }));
		const m = media();
		const r = await renderFrame({ dir, media: m }, v.shots[1]!.id);
		expect(r.path).toBe("video/frames/f.png");
		const gen = calls.find((c) => c.method === "generate")!;
		expect(gen.params.imagePaths).toEqual([join(dir, "comic/characters/lin.png")]);
		expect(gen.params.aspectRatio).toBe("16:9");
		expect(findShot(await loadVideo(dir), v.shots[1]!.id)).toMatchObject({ framePath: "video/frames/f.png", frameStatus: "done" });
	});
	it("warns when the model cannot take references; records failures", async () => {
		const v = await ready();
		await updateComic(dir, (c) => void c.characters.push({ id: "c1", name: "林澜", appearance: "", refPath: "comic/characters/lin.png", locked: true }));
		expect((await renderFrame({ dir, media: media({ edit: false }) }, v.shots[1]!.id)).warning).toContain("不支持参考图");
		const bad: MediaCall = async () => {
			throw new Error("审核未通过");
		};
		await expect(renderFrame({ dir, media: bad }, v.shots[0]!.id)).rejects.toThrow("审核");
		expect(findShot(await loadVideo(dir), v.shots[0]!.id)).toMatchObject({ frameStatus: "failed", frameError: "审核未通过" });
	});
});

describe("shot videos", () => {
	const done = { status: "done", files: [{ path: "" }] };
	const withFile = (name: string) => {
		mkdirSync(join(dir, "video", "shots"), { recursive: true });
		writeFileSync(join(dir, "video", "shots", name), "mp4");
		return { status: "done", files: [{ path: join(dir, "video", "shots", name) }] };
	};

	it("makes the video from an approved frame and saves where it landed", async () => {
		const v = await ready();
		const id = v.shots[0]!.id;
		await updateVideo(dir, (x) => void Object.assign(findShot(x, id)!, { framePath: "video/frames/f.png", frameStatus: "approved" }));
		const m = media({ jobs: { mj1: withFile("a.mp4") } });
		const r = await renderShotVideo({ dir, media: m }, id, { confirmed: true, pollMs: 1 });
		expect(r.path).toBe("video/shots/a.mp4");
		const sub = calls.find((c) => c.method === "video.submit")!;
		expect(sub.params).toMatchObject({ duration: 6, aspectRatio: "16:9", confirmed: true, imagePaths: [join(dir, "video/frames/f.png")] });
		expect(String(sub.params.prompt)).toContain("镜头运动：推镜头");
		const after = findShot(await loadVideo(dir), id)!;
		expect(after).toMatchObject({ videoStatus: "done", videoPath: "video/shots/a.mp4" });
		expect(after.mediaJob).toBeUndefined();
		void done;
	});
	it("will not start from a frame the user has not accepted", async () => {
		const v = await ready();
		const id = v.shots[0]!.id;
		await updateVideo(dir, (x) => void Object.assign(findShot(x, id)!, { framePath: "video/frames/f.png", frameStatus: "done" }));
		await expect(renderShotVideo({ dir, media: media() }, id, { confirmed: true })).rejects.toThrow("确认");
		expect(calls.some((c) => c.method === "video.submit")).toBe(false);
	});
	it("a shot with no frame goes text-to-video", async () => {
		const v = await ready();
		await renderShotVideo({ dir, media: media({ jobs: { mj1: withFile("b.mp4") } }) }, v.shots[2]!.id, { confirmed: true, pollMs: 1 });
		expect(calls.find((c) => c.method === "video.submit")!.params.imagePaths).toBeUndefined();
	});
	it("stops when the cost was not confirmed", async () => {
		const v = await ready();
		await expect(renderShotVideo({ dir, media: media({ submit: { needsConfirmation: { model: "p/m" } } }) }, v.shots[2]!.id, { confirmed: false })).rejects.toThrow("确认费用");
		expect(findShot(await loadVideo(dir), v.shots[2]!.id)!.mediaJob).toBeUndefined();
	});
	it("after a restart it waits for the job on record and does not pay twice", async () => {
		const v = await ready();
		const id = v.shots[2]!.id;
		await updateVideo(dir, (x) => void Object.assign(findShot(x, id)!, { mediaJob: "old", videoStatus: "running" }));
		const m = media({ jobs: { old: withFile("c.mp4") } });
		await renderShotVideo({ dir, media: m }, id, { confirmed: true, pollMs: 1 });
		expect(calls.some((c) => c.method === "video.submit")).toBe(false);
		expect(findShot(await loadVideo(dir), id)!.videoPath).toBe("video/shots/c.mp4");
	});
	it("submits again when the recorded job failed", async () => {
		const v = await ready();
		const id = v.shots[2]!.id;
		await updateVideo(dir, (x) => void Object.assign(findShot(x, id)!, { mediaJob: "old", videoStatus: "running" }));
		await renderShotVideo({ dir, media: media({ jobs: { old: { status: "failed", files: [] }, mj1: withFile("d.mp4") } }) }, id, { confirmed: true, pollMs: 1 });
		expect(calls.filter((c) => c.method === "video.submit")).toHaveLength(1);
	});
	it("records the vendor's reason when the video fails", async () => {
		const v = await ready();
		await expect(renderShotVideo({ dir, media: media({ jobs: { mj1: { status: "failed", files: [], error: "moderation" } } }) }, v.shots[2]!.id, { confirmed: true, pollMs: 1 })).rejects.toThrow("moderation");
		const after = findShot(await loadVideo(dir), v.shots[2]!.id)!;
		expect(after).toMatchObject({ videoStatus: "failed", videoError: "moderation" });
		expect(after.mediaJob).toBeUndefined();
	});
	it("cancelling cancels the media job and leaves the shot as before", async () => {
		const v = await ready();
		const ac = new AbortController();
		const m = media({ jobs: { mj1: { status: "running", files: [] } } });
		const p = renderShotVideo({ dir, media: m, signal: ac.signal }, v.shots[2]!.id, { confirmed: true, pollMs: 5 });
		setTimeout(() => ac.abort(new Error("stop")), 30);
		await expect(p).rejects.toThrow("stop");
		expect(calls.some((c) => c.method === "job.cancel")).toBe(true);
		const after = findShot(await loadVideo(dir), v.shots[2]!.id)!;
		expect(after.videoStatus).toBe("empty");
		expect(after.mediaJob).toBeUndefined();
	});
});

describe("voice", () => {
	it("speaks a shot's dialogue to a file; silent shots and 'off' do nothing", async () => {
		const v = await ready();
		const said: string[] = [];
		const voice = async (text: string, engine: string) => (said.push(`${engine}:${text}`), { audio: Buffer.from("mp3").toString("base64"), mimeType: "audio/mpeg" });
		const r = await renderVoice({ dir, media: media() }, v.shots[1]!.id, voice);
		expect(r.path).toMatch(/^video\/audio\/002-.*\.mp3$/);
		expect(said).toEqual(["edge:信标呢？"]);
		expect(readFileSync(join(dir, r.path!)).toString()).toBe("mp3");
		expect(await renderVoice({ dir, media: media() }, v.shots[0]!.id, voice)).toEqual({});
		await updateVideo(dir, (x) => void (x.voice.engine = "off"));
		expect(await renderVoice({ dir, media: media() }, v.shots[1]!.id, voice)).toEqual({});
		expect(said).toHaveLength(1);
	});
	it("keeps the reason when speech fails", async () => {
		const v = await ready();
		await expect(renderVoice({ dir, media: media() }, v.shots[1]!.id, async () => { throw new Error("没配置语音"); })).rejects.toThrow("没配置语音");
		expect(findShot(await loadVideo(dir), v.shots[1]!.id)!.audioError).toBe("没配置语音");
	});
});

describe("subtitles", () => {
	it("formats times", () => {
		expect(srtTime(0)).toBe("00:00:00,000");
		expect(srtTime(3661.5)).toBe("01:01:01,500");
	});
	it("places each line inside its shot, in proportion to its length, across shots", () => {
		const srt = buildSrt([
			{ duration: 4, dialogue: [] },
			{ duration: 10, dialogue: [{ speaker: "林澜", text: "一二三" }, { text: "四五六七八九" }] },
		]);
		const blocks = srt.trim().split("\n\n");
		expect(blocks).toHaveLength(2);
		expect(blocks[0]).toBe("1\n00:00:04,040 --> 00:00:07,067\n林澜：一二三");
		const end = blocks[1]!.split("\n")[1]!.split(" --> ");
		expect(end[0]! >= "00:00:07,067").toBe(true);
		expect(end[1]! <= "00:00:14,000").toBe(true);
	});
	it("is empty without dialogue", () => {
		expect(buildSrt([{ duration: 3, dialogue: [] }])).toBe("");
	});
	it("fit filter holds a clip to its length, but not a still image", () => {
		expect(fitFilter(1280, 720, 5, false)).toContain("tpad=stop_mode=clone:stop_duration=5");
		expect(fitFilter(1280, 720, 5, true)).not.toContain("tpad");
	});
});

const ffmpegOk = await hasFfmpeg();
describe.skipIf(!ffmpegOk)("compose with ffmpeg", () => {
	const ff = (...a: string[]) => execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...a]);
	const probe = (file: string, entries: string): string => {
		try {
			return execFileSync("ffprobe", ["-v", "error", "-show_entries", entries, "-of", "csv=p=0", file]).toString().trim();
		} catch {
			return "";
		}
	};

	it("joins a video clip and a held frame into one file of the right length, with subtitles", async () => {
		const v = await ready();
		mkdirSync(join(dir, "video", "shots"), { recursive: true });
		mkdirSync(join(dir, "video", "frames"), { recursive: true });
		ff("-f", "lavfi", "-i", "testsrc=duration=2:size=320x240:rate=24", "-pix_fmt", "yuv420p", join(dir, "video/shots/a.mp4"));
		ff("-f", "lavfi", "-i", "color=c=red:s=640x480", "-frames:v", "1", join(dir, "video/frames/f.png"));
		await updateVideo(dir, (x) => {
			Object.assign(x.shots[0]!, { videoPath: "video/shots/a.mp4", duration: 3 });
			Object.assign(x.shots[1]!, { framePath: "video/frames/f.png", duration: 2 });
			x.title = "测试片";
		});
		const progress: string[] = [];
		const r = await composeVideo(dir, { progress: (_d, _t, note) => note && progress.push(note) });
		expect(r.seconds).toBe(5);
		expect(r.missing).toEqual([3]);
		expect(r.path).toBe("video/export/测试片.mp4");
		expect(r.srt).toBe("video/export/测试片.srt");
		expect(existsSync(join(dir, r.path))).toBe(true);
		const dur = Number(probe(join(dir, r.path), "format=duration"));
		expect(dur).toBeGreaterThan(4.6);
		expect(dur).toBeLessThan(5.6);
		expect(probe(join(dir, r.path), "stream=codec_name")).toContain("mov_text");
		expect(probe(join(dir, r.path), "stream=width,height").split(/\r?\n/)[0]).toBe("1280,720");
		expect(readFileSync(join(dir, r.srt!), "utf8")).toContain("林澜：信标呢？");
		expect((await loadVideo(dir)).output).toMatchObject({ path: r.path, seconds: 5 });
		expect(existsSync(join(dir, "video", ".tmp"))).toBe(false);
		expect(progress).toContain("完成");
		void v;
	}, 60_000);

	it("says what is missing when nothing can be shown", async () => {
		await ready();
		await expect(composeVideo(dir, {})).rejects.toThrow("还没有任何镜头");
	});
});
