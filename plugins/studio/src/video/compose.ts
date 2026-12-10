import { spawn } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { writeFileAtomic } from "../fsx.ts";
import { inWork } from "../comic/model.ts";
import { type VideoProject, type VideoShot, loadVideo, sizeOf, updateVideo, videoDir } from "./model.ts";

const pad = (n: number, w = 2) => String(n).padStart(w, "0");

export function srtTime(sec: number): string {
	const ms = Math.round(sec * 1000);
	return `${pad(Math.floor(ms / 3600000))}:${pad(Math.floor((ms % 3600000) / 60000))}:${pad(Math.floor((ms % 60000) / 1000))},${pad(ms % 1000, 3)}`;
}

/** Subtitles for the dialogue: each shot's lines share the shot's time by how long they are. */
export function buildSrt(shots: Pick<VideoShot, "duration" | "dialogue">[]): string {
	const out: string[] = [];
	let at = 0;
	let n = 1;
	for (const s of shots) {
		const lines = s.dialogue.filter((l) => l.text.trim());
		const chars = lines.reduce((sum, l) => sum + [...l.text].length, 0);
		let cursor = at;
		for (const l of lines) {
			const len = (s.duration * 0.92 * [...l.text].length) / Math.max(1, chars);
			const text = l.speaker ? `${l.speaker}：${l.text}` : l.text;
			out.push(`${n++}\n${srtTime(cursor + 0.04)} --> ${srtTime(cursor + len)}\n${text}\n`);
			cursor += len;
		}
		at += s.duration;
	}
	return out.join("\n");
}

export function runFfmpeg(args: string[], signal?: AbortSignal): Promise<void> {
	return new Promise((resolve, reject) => {
		const p = spawn("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...args], { stdio: ["ignore", "ignore", "pipe"], windowsHide: true });
		let err = "";
		p.stderr.on("data", (c: Buffer) => (err = (err + c.toString()).slice(-1500)));
		const onAbort = () => p.kill();
		signal?.addEventListener("abort", onAbort, { once: true });
		p.on("error", (e) => {
			signal?.removeEventListener("abort", onAbort);
			reject((e as NodeJS.ErrnoException).code === "ENOENT" ? new Error("没有找到 ffmpeg。请先安装 ffmpeg 并加入 PATH（Windows: winget install ffmpeg；macOS: brew install ffmpeg）") : e);
		});
		p.on("close", (code) => {
			signal?.removeEventListener("abort", onAbort);
			if (signal?.aborted) return reject(signal.reason ?? new Error("已取消"));
			code === 0 ? resolve() : reject(new Error(`ffmpeg 失败：${err.trim().split("\n").slice(-3).join(" ")}`));
		});
	});
}

export async function hasFfmpeg(): Promise<boolean> {
	try {
		await runFfmpeg(["-version"]);
		return true;
	} catch (err) {
		return !(err instanceof Error && err.message.startsWith("没有找到"));
	}
}

const safe = (s: string) => s.replace(/[\\/:*?"<>|\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 60) || "video";

/** Filter that fits any picture to the output size and gives it a still or moving frame of exactly `d` seconds. */
export function fitFilter(w: number, h: number, d: number, still: boolean): string {
	const fit = `scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:black,setsar=1,fps=24,format=yuv420p`;
	return still ? fit : `${fit},tpad=stop_mode=clone:stop_duration=${d}`;
}

export interface ComposeResult {
	path: string;
	srt?: string;
	seconds: number;
	missing: number[];
}

/**
 * Joins the shots into one MP4. Each shot becomes a clip of exactly its length (its video, else its first frame held
 * still, else skipped), with its speech under it; the clips are then joined and the dialogue subtitles added as a
 * soft track.
 */
export async function composeVideo(dir: string, o: { signal?: AbortSignal; progress?: (done: number, total: number, note?: string) => void }): Promise<ComposeResult> {
	const v = await loadVideo(dir);
	const { w, h } = sizeOf(v.aspect);
	const usable = v.shots.filter((s) => s.videoPath || s.framePath);
	const missing = v.shots.filter((s) => !s.videoPath && !s.framePath).map((s) => s.number);
	if (!usable.length) throw new Error("还没有任何镜头有视频或首帧");
	const work = join(videoDir(dir), ".tmp");
	await rm(work, { recursive: true, force: true });
	await mkdir(work, { recursive: true });
	const total = usable.length + 2;
	try {
		const clips: string[] = [];
		for (const [i, s] of usable.entries()) {
			o.signal?.throwIfAborted();
			o.progress?.(i, total, `镜头 ${s.number}`);
			const clip = join(work, `${pad(i, 3)}.mp4`);
			const still = !s.videoPath;
			const input = s.videoPath ? ["-i", join(dir, s.videoPath)] : ["-loop", "1", "-framerate", "24", "-t", String(s.duration), "-i", join(dir, s.framePath!)];
			const audio = s.audioPath ? ["-i", join(dir, s.audioPath)] : ["-f", "lavfi", "-t", String(s.duration), "-i", "anullsrc=r=44100:cl=stereo"];
			await runFfmpeg(
				[
					...input,
					...audio,
					"-map", "0:v:0",
					"-map", "1:a:0",
					"-vf", fitFilter(w, h, s.duration, still),
					"-af", `aresample=44100,aformat=channel_layouts=stereo,apad,atrim=0:${s.duration}`,
					"-t", String(s.duration),
					"-c:v", "libx264", "-preset", "veryfast", "-crf", "20",
					"-c:a", "aac", "-b:a", "128k",
					"-movflags", "+faststart",
					clip,
				],
				o.signal,
			);
			clips.push(clip);
		}
		o.progress?.(usable.length, total, "拼接");
		const list = join(work, "list.txt");
		await writeFile(list, clips.map((c) => `file '${c.replace(/\\/g, "/").replace(/'/g, "'\\''")}'`).join("\n"));
		const joined = join(work, "joined.mp4");
		await runFfmpeg(["-f", "concat", "-safe", "0", "-i", list, "-c", "copy", joined], o.signal);

		const exportDir = join(videoDir(dir), "export");
		await mkdir(exportDir, { recursive: true });
		const base = safe(v.title);
		const out = join(exportDir, `${base}.mp4`);
		const srtText = buildSrt(usable);
		let srtPath: string | undefined;
		o.progress?.(usable.length + 1, total, "字幕");
		if (srtText.trim()) {
			srtPath = join(exportDir, `${base}.srt`);
			await writeFileAtomic(srtPath, srtText);
			await runFfmpeg(["-i", joined, "-i", srtPath, "-map", "0", "-map", "1", "-c", "copy", "-c:s", "mov_text", "-metadata:s:s:0", "language=chi", out], o.signal);
		} else {
			await runFfmpeg(["-i", joined, "-c", "copy", out], o.signal);
		}
		const seconds = usable.reduce((n, s) => n + s.duration, 0);
		const result = { path: inWork(dir, out), srt: srtPath ? inWork(dir, srtPath) : undefined, seconds, missing };
		await updateVideo(dir, (x: VideoProject) => {
			x.output = { path: result.path, srt: result.srt, seconds, at: Date.now() };
		});
		o.progress?.(total, total, "完成");
		return result;
	} finally {
		await rm(work, { recursive: true, force: true }).catch(() => undefined);
	}
}
