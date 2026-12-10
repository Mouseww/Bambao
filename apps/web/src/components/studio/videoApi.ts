import { type StudioJob, studio } from "./api.ts";

/** Mirrors plugins/studio/src/video/model.ts. */
export interface VideoShot {
	id: string;
	number: number;
	title: string;
	shotType: string;
	camera: string;
	action: string;
	characters: string[];
	dialogue: { speaker?: string; text: string }[];
	duration: number;
	framePath?: string;
	frameStatus: "empty" | "done" | "approved" | "failed";
	frameError?: string;
	videoPath?: string;
	videoStatus: "empty" | "running" | "done" | "failed";
	videoError?: string;
	audioPath?: string;
	audioError?: string;
}
export interface Video {
	title: string;
	targetSeconds: number;
	aspect: "16:9" | "9:16" | "1:1";
	style: string;
	voice: { engine: "off" | "edge" | "local" | "api" };
	videoModel?: string;
	imageModel?: string;
	script: string;
	cast: { name: string; appearance: string }[];
	scenes: { id: string; title: string }[];
	shots: VideoShot[];
	output?: { path: string; srt?: string; seconds: number; at: number };
}
export interface VideoEstimate {
	model: string;
	estimate?: { amount: number; currency: string };
	spentToday: number;
	dailyLimit: number;
	needsConfirm: boolean;
	shots: number;
	seconds: number;
}
export type VideoKind = "video.script" | "video.plan" | "video.frame" | "video.shot" | "video.voice" | "video.compose";

export const videoApi = {
	get: (ws: string, work: string) => studio<{ video: Video; cameras: string[]; shotTypes: string[]; ffmpeg: boolean }>(ws, "video.get", { work }),
	save: (ws: string, work: string, patch: Record<string, unknown>) => studio<{ video: Video }>(ws, "video.save", { work, patch }),
	shot: (ws: string, work: string, action: "add" | "delete" | "move" | "approve" | "edit", shotId?: string, patch: Record<string, unknown> = {}) => studio<{ video: Video }>(ws, "video.shot", { work, action, shotId, patch }),
	run: (ws: string, work: string, kind: VideoKind, input: Record<string, unknown> = {}) => studio<{ jobs: StudioJob[] }>(ws, "video.run", { work, kind, input }),
	estimate: (ws: string, work: string, shotId?: string) => studio<VideoEstimate>(ws, "video.estimate", { work, shotId, all: !shotId }),
	file: (ws: string, work: string, path: string) => studio<{ mimeType: string; data: string }>(ws, "comic.image", { work, path }),
};
