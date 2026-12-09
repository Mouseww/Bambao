// browser_fetch: read a page or call a JSON endpoint over plain HTTP, no Chromium needed. No JavaScript is run.
import { UserFacingError, checkUrl } from "./browser.ts";
import { type PageLink, linksOf, looksClientRendered, mainText, parseHtml, select, textOf, titleOf } from "./html.ts";

export type FetchMode = "text" | "links" | "raw";

export interface FetchParams {
	url: string;
	mode?: FetchMode;
	selector?: string;
	headers?: Record<string, string>;
	maxChars?: number;
	offset?: number;
	timeoutMs?: number;
}

export const MAX_BODY_BYTES = 2_000_000;
const DEFAULT_CHARS = 8_000;
const MAX_CHARS = 30_000;
const DEFAULT_TIMEOUT = 20_000;
const MAX_TIMEOUT = 60_000;
const UA = "Mozilla/5.0 (compatible; Bambao/1.0)";
/** Headers the model may not set: they would break the request or lie about it. */
const FORBIDDEN_HEADERS = /^(host|content-length|connection|transfer-encoding|upgrade|te)$/i;

const clamp = (v: unknown, lo: number, hi: number, dflt: number) => (typeof v === "number" && Number.isFinite(v) ? Math.round(Math.min(hi, Math.max(lo, v))) : dflt);

export function buildHeaders(extra: Record<string, string> | undefined, lang: string): Record<string, string> {
	const h: Record<string, string> = { "user-agent": UA, accept: "text/html,application/xhtml+xml,application/json;q=0.9,text/plain;q=0.8,*/*;q=0.5", "accept-language": `${lang},en;q=0.8` };
	for (const [k, v] of Object.entries(extra ?? {})) {
		if (typeof v === "string" && /^[\w-]+$/.test(k) && !FORBIDDEN_HEADERS.test(k) && !/[\r\n]/.test(v)) h[k.toLowerCase()] = v;
	}
	return h;
}

/** Reads at most `max` bytes; `cut` says the body was longer. */
async function readBody(res: Response, max: number): Promise<{ bytes: Uint8Array; cut: boolean }> {
	if (!res.body) return { bytes: new Uint8Array(0), cut: false };
	const reader = res.body.getReader();
	const parts: Uint8Array[] = [];
	let size = 0;
	let cut = false;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		if (size + value.length > max) {
			parts.push(value.subarray(0, max - size));
			size = max;
			cut = true;
			await reader.cancel().catch(() => {});
			break;
		}
		parts.push(value);
		size += value.length;
	}
	const bytes = new Uint8Array(size);
	let at = 0;
	for (const p of parts) {
		bytes.set(p, at);
		at += p.length;
	}
	return { bytes, cut };
}

export function decodeBody(bytes: Uint8Array, contentType: string): string {
	let label = /charset\s*=\s*["']?([\w-]+)/i.exec(contentType)?.[1];
	if (!label && /html|xml/i.test(contentType)) label = /<meta[^>]+charset\s*=\s*["']?([\w-]+)/i.exec(new TextDecoder("latin1").decode(bytes.subarray(0, 4096)))?.[1];
	try {
		return new TextDecoder(label ?? "utf-8").decode(bytes);
	} catch {
		return new TextDecoder("utf-8").decode(bytes);
	}
}

function failure(url: string, err: unknown): UserFacingError {
	const e = err as { name?: string; message?: string; cause?: { code?: string; message?: string } };
	if (e.name === "TimeoutError") return new UserFacingError(`请求超时：${url}`);
	const why = e.cause?.code ?? e.cause?.message ?? e.message ?? String(err);
	return new UserFacingError(`请求失败：${url}（${why}）`);
}

const fmtLinks = (links: PageLink[]) => links.map((l, i) => `${i + 1}. ${l.text || "(无文字)"} | ${l.url}`).join("\n");

function page(body: string, p: FetchParams, head: string, extra: string[]): string {
	const max = clamp(p.maxChars, 500, MAX_CHARS, DEFAULT_CHARS);
	const offset = clamp(p.offset, 0, Number.MAX_SAFE_INTEGER, 0);
	const slice = body.slice(offset, offset + max);
	const lines = [head, ...extra, "", slice || "(空)"];
	if (offset + max < body.length) lines.push("", `[已截断：共 ${body.length} 字，从 offset=${offset + max} 继续读取]`);
	return lines.join("\n");
}

/** Pure part: turns a fetched body into the text the model sees. */
export function render(body: string, contentType: string, finalUrl: string, p: FetchParams, cut: boolean, status: string): string {
	const mode = p.mode ?? "text";
	const head = `${status} ${contentType || "未知类型"} ${finalUrl}`;
	const notes = cut ? [`注意：响应超过 ${MAX_BODY_BYTES / 1_000_000} MB，只读取了前面一部分`] : [];
	if (mode === "raw") return page(body, p, head, notes);
	if (/json/i.test(contentType)) {
		if (p.selector) notes.push("提示：selector 只对 HTML 有效，已忽略");
		try {
			return page(JSON.stringify(JSON.parse(body), null, 2), p, head, notes);
		} catch {
			return page(body, p, head, notes);
		}
	}
	if (!/html|xml/i.test(contentType) && !/^\s*</.test(body)) return page(body, p, head, notes);

	const root = parseHtml(body);
	let scope = root;
	if (p.selector) {
		let found;
		try {
			found = select(root, p.selector);
		} catch (e) {
			throw new UserFacingError((e as Error).message);
		}
		if (!found.length) return `${head}\n\n没有元素匹配 selector：${p.selector}${looksClientRendered(root, textOf(root)) ? "\n页面像是由 JavaScript 渲染的，试试 browser_navigate" : ""}`;
		scope = { tag: "#sel", attrs: {}, children: found, parent: undefined };
		notes.push(`匹配 ${found.length} 个元素`);
	}
	const title = titleOf(root);
	if (title) notes.unshift(`标题：${title}`);
	if (mode === "links") {
		const links = linksOf(scope, finalUrl);
		return page(fmtLinks(links), p, head, [...notes, `链接 ${links.length} 个`]);
	}
	const text = p.selector ? scope.children.map((c) => (typeof c === "string" ? c : textOf(c))).filter(Boolean).join("\n\n") : mainText(root);
	if (!p.selector && looksClientRendered(root, text)) notes.push("提示：正文几乎为空，页面可能由 JavaScript 渲染，需要时改用 browser_navigate");
	return page(text, p, head, notes);
}

export async function fetchPage(p: FetchParams, lang: string, signal?: AbortSignal): Promise<string> {
	const url = (p.url ?? "").trim();
	if (!/^https?:\/\//i.test(url)) throw new UserFacingError("browser_fetch 只接受 http(s) 地址");
	checkUrl(url);
	const timeout = AbortSignal.timeout(clamp(p.timeoutMs, 1_000, MAX_TIMEOUT, DEFAULT_TIMEOUT));
	let res: Response;
	try {
		res = await fetch(url, { headers: buildHeaders(p.headers, lang), redirect: "follow", signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
	} catch (e) {
		throw failure(url, e);
	}
	const contentType = res.headers.get("content-type") ?? "";
	const status = `HTTP ${res.status}`;
	if (/^(image|audio|video)\/|octet-stream|zip|pdf/i.test(contentType)) {
		await res.body?.cancel().catch(() => {});
		return `${status} ${contentType} ${res.url || url}\n\n这是二进制内容（${res.headers.get("content-length") ?? "大小未知"} 字节），browser_fetch 不读取它。`;
	}
	let read;
	try {
		read = await readBody(res, MAX_BODY_BYTES);
	} catch (e) {
		throw failure(url, e);
	}
	return render(decodeBody(read.bytes, contentType), contentType, res.url || url, p, read.cut, status);
}
