import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { readJson, writeJsonAtomic } from "../fsx.ts";

export const VIDEO_SCHEMA = 1;

export type Aspect = "16:9" | "9:16" | "1:1";

export interface CastMember {
	name: string;
	appearance: string;
}

export interface Scene {
	id: string;
	title: string;
	location: string;
	time: string;
	atmosphere: string;
}

export interface Line {
	speaker?: string;
	text: string;
}

export interface VideoShot {
	id: string;
	number: number;
	sceneId?: string;
	title: string;
	shotType: string;
	camera: string;
	/** What happens in the picture. */
	action: string;
	/** Names from the cast. */
	characters: string[];
	dialogue: Line[];
	/** Seconds. */
	duration: number;
	/** First-frame picture, relative to the work folder. */
	framePath?: string;
	/** "approved": the user accepted the frame, so the video may be made from it. */
	frameStatus: "empty" | "done" | "approved" | "failed";
	frameError?: string;
	videoPath?: string;
	videoStatus: "empty" | "running" | "done" | "failed";
	videoError?: string;
	/** The media plugin's job, kept so a restart picks the same job up instead of paying twice. */
	mediaJob?: string;
	audioPath?: string;
	audioError?: string;
}

export interface VoiceSettings {
	/** "off": no speech; otherwise the voice plugin's engine. */
	engine: "off" | "edge" | "local" | "api";
}

export interface VideoProject {
	schemaVersion: number;
	title: string;
	targetSeconds: number;
	aspect: Aspect;
	/** Words that fix the look of every picture. */
	style: string;
	voice: VoiceSettings;
	/** "providerId/modelId". Empty means the defaults. */
	videoModel?: string;
	imageModel?: string;
	script: string;
	cast: CastMember[];
	scenes: Scene[];
	shots: VideoShot[];
	source?: { type: "chapter" | "text"; chapter?: number };
	/** The last composed file, relative to the work folder. */
	output?: { path: string; srt?: string; seconds: number; at: number };
}

export const blankVideo = (): VideoProject => ({
	schemaVersion: VIDEO_SCHEMA,
	title: "",
	targetSeconds: 60,
	aspect: "16:9",
	style: "电影感写实风格，自然光，细腻的质感，色调统一",
	voice: { engine: "edge" },
	script: "",
	cast: [],
	scenes: [],
	shots: [],
});

export const newId = (): string => randomBytes(4).toString("hex");

export const videoDir = (workDir: string) => join(workDir, "video");
const videoFile = (workDir: string) => join(videoDir(workDir), "video.json");

const locks = new Map<string, Promise<unknown>>();

export async function loadVideo(workDir: string): Promise<VideoProject> {
	const raw = await readJson<Partial<VideoProject>>(videoFile(workDir), () => ({}));
	const base = blankVideo();
	return { ...base, ...raw, voice: { ...base.voice, ...(raw.voice ?? {}) } };
}

export function updateVideo(workDir: string, fn: (v: VideoProject) => VideoProject | void | Promise<VideoProject | void>): Promise<VideoProject> {
	const prev = locks.get(workDir) ?? Promise.resolve();
	const run = async () => {
		const cur = await loadVideo(workDir);
		const next = (await fn(cur)) ?? cur;
		await writeJsonAtomic(videoFile(workDir), next);
		return next;
	};
	const result = prev.then(run, run);
	locks.set(workDir, result.catch(() => undefined));
	return result;
}

export const renumber = (v: VideoProject): void => v.shots.forEach((s, i) => (s.number = i + 1));

export const findShot = (v: VideoProject, id: string): VideoShot | undefined => v.shots.find((s) => s.id === id);

/** Total seconds of all shots. */
export const totalSeconds = (v: VideoProject): number => v.shots.reduce((n, s) => n + s.duration, 0);

/** Output size for an aspect ratio. */
export function sizeOf(aspect: Aspect): { w: number; h: number } {
	return aspect === "9:16" ? { w: 720, h: 1280 } : aspect === "1:1" ? { w: 1024, h: 1024 } : { w: 1280, h: 720 };
}
