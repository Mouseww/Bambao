import { readFile } from "node:fs/promises";
import { basename, extname } from "node:path";

export interface WechatConfig {
	appId: string;
	appSecret: string;
	author?: string;
}

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

const MIME: Record<string, string> = { ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp", ".gif": "image/gif" };
const MAX_IMAGE = 10 * 1024 * 1024;
const API = "https://api.weixin.qq.com/cgi-bin";

interface WxError {
	errcode?: number;
	errmsg?: string;
}

/** What a WeChat error code means to the person who has to fix it. */
export function explainWechat(code: number, msg: string): string {
	if (code === 40164 || code === 61004) return "公众号后台没有把本机的出口 IP 加入白名单。到公众号后台「设置与开发 › 基本配置 › IP 白名单」添加后再试";
	if (code === 40013 || code === 40125 || code === 40001) return "AppID 或 AppSecret 不对";
	if (code === 45009) return "今天的接口调用次数用完了";
	if (code === 53404) return "账号没有草稿箱接口的权限（订阅号未认证时常见）";
	return `微信接口出错 ${code}：${msg}`;
}

export class WechatClient {
	private token?: { value: string; until: number };
	private readonly config: WechatConfig;
	private readonly fetchFn: Fetch;
	private readonly now: () => number;
	constructor(config: WechatConfig, fetchFn: Fetch = fetch, now: () => number = Date.now) {
		this.config = config;
		this.fetchFn = fetchFn;
		this.now = now;
	}

	private async json<T extends WxError>(res: Response): Promise<T> {
		if (!res.ok) throw new Error(`微信接口返回 ${res.status}`);
		const j = (await res.json()) as T;
		if (j.errcode) throw new Error(explainWechat(j.errcode, j.errmsg ?? ""));
		return j;
	}

	async accessToken(): Promise<string> {
		if (this.token && this.token.until > this.now()) return this.token.value;
		const res = await this.fetchFn(`${API}/token?grant_type=client_credential&appid=${encodeURIComponent(this.config.appId)}&secret=${encodeURIComponent(this.config.appSecret)}`);
		const j = await this.json<WxError & { access_token?: string; expires_in?: number }>(res);
		if (!j.access_token) throw new Error("微信没有返回 access_token");
		this.token = { value: j.access_token, until: this.now() + Math.max(60, (j.expires_in ?? 7200) - 300) * 1000 };
		return j.access_token;
	}

	private async upload(url: string, file: string): Promise<WxError & Record<string, unknown>> {
		const mime = MIME[extname(file).toLowerCase()];
		if (!mime) throw new Error(`不支持的图片格式：${basename(file)}`);
		const data = await readFile(file);
		if (data.length > MAX_IMAGE) throw new Error(`图片超过 10MB：${basename(file)}`);
		const form = new FormData();
		form.append("media", new Blob([data as unknown as Uint8Array<ArrayBuffer>], { type: mime }), basename(file));
		return this.json(await this.fetchFn(url, { method: "POST", body: form }));
	}

	/** A picture used inside the article; returns its address on WeChat's servers. */
	async uploadBodyImage(file: string): Promise<string> {
		const j = await this.upload(`${API}/media/uploadimg?access_token=${await this.accessToken()}`, file);
		if (typeof j.url !== "string") throw new Error("微信没有返回图片地址");
		return j.url;
	}

	/** The cover: a permanent thumb material; returns its media id. */
	async uploadCover(file: string): Promise<string> {
		const j = await this.upload(`${API}/material/add_material?access_token=${await this.accessToken()}&type=thumb`, file);
		if (typeof j.media_id !== "string") throw new Error("微信没有返回封面素材 id");
		return j.media_id;
	}

	async addDraft(a: { title: string; author?: string; digest?: string; html: string; coverMediaId: string }): Promise<string> {
		const body = JSON.stringify({ articles: [{ title: a.title.slice(0, 64), author: (a.author ?? this.config.author ?? "").slice(0, 8), digest: (a.digest ?? "").slice(0, 120), content: a.html, thumb_media_id: a.coverMediaId, need_open_comment: 0, only_fans_can_comment: 0 }] });
		const j = await this.json<WxError & { media_id?: string }>(await this.fetchFn(`${API}/draft/add?access_token=${await this.accessToken()}`, { method: "POST", headers: { "content-type": "application/json; charset=utf-8" }, body }));
		if (!j.media_id) throw new Error("微信没有返回草稿 id");
		return j.media_id;
	}
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Plain chapter text to article HTML: one paragraph per line, with inline styles because the editor drops stylesheets. */
export function chapterHtml(body: string, opts: { footer?: string } = {}): string {
	const p = "margin:0 0 1.2em;line-height:1.9;font-size:16px;color:#333;text-align:justify;";
	const paras = body
		.replace(/\r\n/g, "\n")
		.split(/\n+/)
		.map((l) => l.trim())
		.filter(Boolean)
		.map((l) => `<p style="${p}">${esc(l)}</p>`);
	if (opts.footer?.trim()) paras.push(`<p style="${p}color:#888;font-size:14px;text-align:center;">${esc(opts.footer.trim())}</p>`);
	return paras.join("");
}
