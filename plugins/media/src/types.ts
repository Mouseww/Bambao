import type { GatewayAuth } from "@bambao/protocol";

export type MediaKind = "image" | "video";
export type MediaProtocol = "openai-images" | "openai-videos" | "gemini" | "fal";
export const PROTOCOLS: readonly MediaProtocol[] = ["openai-images", "openai-videos", "gemini", "fal"];

export interface MediaModel {
	/** The id sent to the vendor. */
	id: string;
	name?: string;
	kind: MediaKind;
	caps: { edit?: boolean; imageToVideo?: boolean; sizes?: string[]; aspectRatios?: string[]; durations?: number[]; maxImages?: number; audio?: boolean };
	/** One call's price, when the vendor gives one; used for confirmation and the daily limit. */
	price?: { unit: "image" | "second"; amount: number; currency: string };
}

export interface MediaProvider {
	id: string;
	name: string;
	protocol: MediaProtocol;
	baseUrl: string;
	auth: GatewayAuth;
	/** Write-only: returned to clients masked. */
	apiKey?: string;
	headers?: Record<string, string>;
	models: MediaModel[];
	enabled?: boolean;
	/** Managed by Bambao itself; clients may not edit it. */
	readOnly?: boolean;
}

export interface MediaImage {
	mimeType: string;
	/** Base64, no data: prefix. */
	data: string;
}

export interface MediaRequest {
	kind: MediaKind;
	/** The vendor's model id. */
	model: string;
	prompt: string;
	size?: string;
	aspectRatio?: string;
	count?: number;
	/** Seconds, video only. */
	duration?: number;
	/** Reference images: edit source for images, first frame for video. */
	images?: MediaImage[];
}

export interface MediaAsset {
	mimeType: string;
	data?: Buffer;
	/** A vendor URL to download when `data` is absent. */
	url?: string;
	/** Headers the download needs (some vendors protect their result URLs). */
	headers?: Record<string, string>;
}

export type Submitted = { done: MediaAsset[] } | { taskId: string };
export type TaskState = { status: "queued" | "running" } | { status: "done"; assets: MediaAsset[] } | { status: "failed"; reason: string };

export interface Resolved {
	provider: MediaProvider;
	baseUrl: string;
	/** Auth and custom headers, ready to send. */
	headers: Record<string, string>;
	fetchImpl: typeof fetch;
}

export interface MediaAdapter {
	protocol: MediaProtocol;
	submit(req: MediaRequest, p: Resolved, signal?: AbortSignal): Promise<Submitted>;
	poll?(taskId: string, p: Resolved, signal?: AbortSignal): Promise<TaskState>;
	cancel?(taskId: string, p: Resolved, signal?: AbortSignal): Promise<void>;
}

export interface MediaSettings {
	/** "providerId/modelId". */
	defaultImage?: string;
	defaultVideo?: string;
	/** Money spent per day; 0 means no limit. The unit is whatever the models' prices use. */
	dailyLimit: number;
	/** Calls per day; 0 means no limit. */
	dailyCountLimit: number;
	confirmVideo: boolean;
	/** "providerId/modelId" that no longer ask before generating a video. */
	noAsk: string[];
}

export const DEFAULT_SETTINGS: MediaSettings = { dailyLimit: 0, dailyCountLimit: 0, confirmVideo: true, noAsk: [] };
