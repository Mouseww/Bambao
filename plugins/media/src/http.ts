import type { GatewayAuth } from "@bambao/protocol";
import type { MediaProvider, Resolved } from "./types.ts";

export function mask(secret: string | undefined): string {
	if (!secret) return "";
	if (secret.length <= 8) return "••••";
	return `${secret.slice(0, 3)}…${secret.slice(-4)}`;
}

/** How a protocol sends its key when the provider's auth is "native". */
export type NativeAuth = (key: string) => Record<string, string>;

export function authHeaders(auth: GatewayAuth, key: string | undefined, native: NativeAuth): Record<string, string> {
	if (!key || auth.type === "none") return {};
	if (auth.type === "bearer") return { Authorization: `Bearer ${key}` };
	if (auth.type === "header") return { [auth.header]: `${auth.prefix ?? ""}${key}` };
	return native(key);
}

export const bearerNative: NativeAuth = (key) => ({ Authorization: `Bearer ${key}` });

export function resolve(provider: MediaProvider, native: NativeAuth, fetchImpl: typeof fetch): Resolved {
	return {
		provider,
		baseUrl: provider.baseUrl.replace(/\/+$/, ""),
		headers: { ...(provider.headers ?? {}), ...authHeaders(provider.auth, provider.apiKey, native) },
		fetchImpl,
	};
}

/** Short, readable reason for a failed vendor response. Never includes request headers or keys. */
export async function failure(res: Response): Promise<Error> {
	let detail = "";
	try {
		const text = await res.text();
		try {
			const j = JSON.parse(text) as { error?: { message?: string } | string; message?: string; detail?: string };
			detail = (typeof j.error === "string" ? j.error : j.error?.message) ?? j.message ?? j.detail ?? text;
		} catch {
			detail = text;
		}
	} catch {
		// no body
	}
	detail = detail.replace(/\s+/g, " ").trim().slice(0, 300);
	const hint =
		res.status === 401 || res.status === 403
			? "密钥无效或无权限"
			: res.status === 402 || res.status === 429
				? "额度不足或请求太频繁"
				: res.status === 400 && /safety|policy|moderation|审核|违规|content/i.test(detail)
					? "内容审核未通过，请修改提示词"
					: res.status === 400
						? "参数不被这个模型支持"
						: res.status >= 500
							? "服务暂时不可用"
							: "请求失败";
	return new Error(`${hint}（HTTP ${res.status}）${detail ? `：${detail}` : ""}`);
}

export async function json<T>(res: Response): Promise<T> {
	if (!res.ok) throw await failure(res);
	return (await res.json()) as T;
}

export function join(base: string, path: string): string {
	return `${base.replace(/\/+$/, "")}/${path.replace(/^\/+/, "")}`;
}

export function toBlob(b64: string, mimeType: string): Blob {
	return new Blob([Buffer.from(b64, "base64")], { type: mimeType });
}

export function extOf(mimeType: string): string {
	const m = mimeType.toLowerCase();
	if (m.includes("png")) return "png";
	if (m.includes("jpeg") || m.includes("jpg")) return "jpg";
	if (m.includes("webp")) return "webp";
	if (m.includes("gif")) return "gif";
	if (m.includes("mp4")) return "mp4";
	if (m.includes("webm")) return "webm";
	if (m.includes("quicktime")) return "mov";
	return "bin";
}
