import { bearerNative, resolve } from "../http.ts";
import type { MediaAdapter, MediaProtocol, MediaProvider, Resolved } from "../types.ts";
import { fal, falNative } from "./fal.ts";
import { gemini, geminiNative } from "./gemini.ts";
import { openaiImages } from "./openai-images.ts";
import { openaiVideos } from "./openai-videos.ts";

const ADAPTERS = new Map<MediaProtocol, MediaAdapter>([
	["openai-images", openaiImages],
	["openai-videos", openaiVideos],
	["gemini", gemini],
	["fal", fal],
]);

/** Other plugins can add a protocol of their own. */
export function registerAdapter(adapter: MediaAdapter): void {
	ADAPTERS.set(adapter.protocol, adapter);
}

export function adapterFor(protocol: MediaProtocol): MediaAdapter {
	const a = ADAPTERS.get(protocol);
	if (!a) throw new Error(`不支持的协议：${protocol}`);
	return a;
}

const NATIVE = { "openai-images": bearerNative, "openai-videos": bearerNative, gemini: geminiNative, fal: falNative };

export function resolveProvider(provider: MediaProvider, fetchImpl: typeof fetch = fetch): Resolved {
	return resolve(provider, NATIVE[provider.protocol] ?? bearerNative, fetchImpl);
}

/** Where each protocol's base URL usually points, for pre-filling the add form. */
export const PROTOCOL_DEFAULTS: Record<MediaProtocol, { baseUrl: string; models: { id: string; kind: "image" | "video" }[] }> = {
	"openai-images": { baseUrl: "https://api.openai.com/v1", models: [{ id: "gpt-image-1", kind: "image" }] },
	"openai-videos": { baseUrl: "https://api.openai.com/v1", models: [{ id: "sora-2", kind: "video" }] },
	gemini: {
		baseUrl: "https://generativelanguage.googleapis.com/v1beta",
		models: [
			{ id: "gemini-2.5-flash-image", kind: "image" },
			{ id: "imagen-4.0-generate-001", kind: "image" },
			{ id: "veo-3.1-fast-generate-preview", kind: "video" },
		],
	},
	fal: { baseUrl: "https://queue.fal.run", models: [{ id: "fal-ai/flux/dev", kind: "image" }, { id: "fal-ai/kling-video/v2.1/standard/image-to-video", kind: "video" }] },
};
