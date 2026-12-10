import { chmod, readdir, writeFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { Type } from "typebox";
import { inWork } from "../comic/model.ts";
import { readJson } from "../fsx.ts";
import { splitChapter } from "../novel/format.ts";
import { readChapter } from "../novel/model.ts";
import { type Rpc, type StudioRuntime, str, workOf, workspaceContaining } from "../runtime.ts";
import { getWork, touchWork, workDir } from "../works.ts";
import { fillChapter, loginStatus, startLogin } from "./fanqie.ts";
import { type PublishRecord, addRecord, lastSent, listRecords } from "./records.ts";
import { WechatClient, type WechatConfig, chapterHtml } from "./wechat.ts";

export const PUBLISH_KINDS = ["publish.wechat", "publish.fanqie"] as const;

interface Secrets {
	wechat?: WechatConfig;
	fanqie?: { url?: string };
}

const IMAGE_EXT = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif"]);
const SKIP_DIRS = new Set([".history", "node_modules", "export"]);

/** Image files inside a work folder (relative paths, at most 4 levels deep), for the cover picker. */
async function listImages(root: string, dir = "", depth = 0): Promise<string[]> {
	if (depth > 4) return [];
	const entries = await readdir(join(root, dir), { withFileTypes: true }).catch(() => []);
	const out: string[] = [];
	for (const e of entries) {
		const rel = dir ? `${dir}/${e.name}` : e.name;
		if (e.isDirectory()) {
			if (!SKIP_DIRS.has(e.name)) out.push(...(await listImages(root, rel, depth + 1)));
		} else if (IMAGE_EXT.has(extname(e.name).toLowerCase())) out.push(rel);
		if (out.length >= 200) break;
	}
	return out;
}

const opt = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);

export function setupPublish(rt: StudioRuntime, rpc: Rpc, deps: { dataDir: string; fetchFn?: typeof fetch }): void {
	const { ctx, jobs } = rt;
	const file = join(deps.dataDir, "publish.json");
	const read = () => readJson<Secrets>(file, () => ({}));
	const write = async (s: Secrets) => {
		await writeFile(file, JSON.stringify(s, null, 2), { mode: 0o600 });
		await chmod(file, 0o600).catch(() => undefined);
	};
	const mask = (s: string) => (s.length <= 6 ? "••••" : `${s.slice(0, 2)}••••${s.slice(-2)}`);
	const view = (s: Secrets) => ({ wechat: s.wechat ? { appId: s.wechat.appId, appSecretMasked: mask(s.wechat.appSecret), author: s.wechat.author ?? "" } : undefined, fanqie: { url: s.fanqie?.url ?? "" } });

	rpc("publish.settings", async () => view(await read()));
	rpc("publish.settings.save", async (p) => {
		const s = await read();
		const w = p.wechat as { appId?: unknown; appSecret?: unknown; author?: unknown } | undefined;
		if (w) {
			const appId = opt(w.appId);
			if (!appId) delete s.wechat;
			else s.wechat = { appId, // An empty secret field keeps the saved one: it was never sent back to the page.
				appSecret: opt(w.appSecret) ?? s.wechat?.appSecret ?? "", author: opt(w.author) };
			if (s.wechat && !s.wechat.appSecret) throw new Error("请填写 AppSecret");
		}
		const f = p.fanqie as { url?: unknown } | undefined;
		if (f) {
			const url = opt(f.url);
			if (url && !/^https:\/\/fanqienovel\.com\//.test(url)) throw new Error("地址要以 https://fanqienovel.com/ 开头");
			s.fanqie = { url };
		}
		await write(s);
		return view(s);
	});
	const browser = async (method: string, params: Record<string, unknown>) => {
		try {
			return await ctx.callPlugin("browser", method, params);
		} catch (err) {
			const m = err instanceof Error ? err.message : String(err);
			throw new Error(/pluginMethodNotFound|not found|未找到/i.test(m) ? "浏览器插件没有启用，请在「设置 › Bambao 插件」里打开 browser" : m);
		}
	};
	rpc("publish.fanqie.login", () => startLogin(browser));
	rpc("publish.fanqie.loginStatus", (p) => loginStatus(browser, str(p.tab, "tab")));
	rpc("publish.images", async (p) => {
		const w = await workOf(ctx, p);
		return { images: await listImages(w.dir) };
	});
	rpc("publish.records", async (p) => {
		const w = await workOf(ctx, p);
		return { records: await listRecords(w.dir) };
	});
	rpc("publish.run", async (p) => {
		const w = await workOf(ctx, p);
		const kind = str(p.kind, "kind");
		if (kind !== "publish.wechat" && kind !== "publish.fanqie") throw new Error("不认识的发布方式");
		const chapter = Number(p.chapter);
		if (!Number.isInteger(chapter) || chapter < 1) throw new Error("请选一章");
		const sent = lastSent(await listRecords(w.dir), kind === "publish.wechat" ? "wechat-mp" : "fanqie", chapter);
		if (sent && p.again !== true) return { already: sent };
		const job = jobs.enqueue({ workspace: w.workspace, work: w.work.name, kind, category: "publish", title: kind === "publish.wechat" ? `公众号草稿：第 ${chapter} 章` : `番茄填稿：第 ${chapter} 章`, input: { chapter, cover: opt(p.cover), digest: opt(p.digest), draft: p.draft === true } });
		return { job };
	});

	// ---------- job handlers ----------

	async function loadChapter(dir: string, n: number) {
		const ch = await readChapter(dir, n);
		if (!ch || !ch.text.trim()) throw new Error(`第 ${n} 章还没有内容`);
		const sp = splitChapter(ch.text, n);
		return { title: sp.title, body: sp.body || ch.text };
	}

	jobs.register("publish.wechat", async (job, run) => {
		const i = job.input as { chapter: number; cover?: string; digest?: string };
		const dir = workDir(job.workspace, job.work);
		const cfg = (await read()).wechat;
		if (!cfg) throw new Error("还没有填公众号的 AppID 和 AppSecret，请到发布页设置");
		if (!i.cover) throw new Error("公众号文章需要封面图，请选一张图片");
		const ch = await loadChapter(dir, i.chapter);
		const fail = async (err: unknown): Promise<never> => {
			await addRecord(dir, { platform: "wechat-mp", chapter: i.chapter, title: ch.title, mode: "draft", result: "failed", detail: err instanceof Error ? err.message : String(err) });
			throw err;
		};
		try {
			const client = new WechatClient(cfg, deps.fetchFn);
			run.progress(0, 3, "上传封面");
			const cover = await client.uploadCover(join(dir, inWork(dir, i.cover)));
			run.signal.throwIfAborted();
			run.progress(1, 3, "新建草稿");
			const id = await client.addDraft({ title: ch.title, digest: i.digest ?? ch.body.replace(/\s+/g, " ").slice(0, 100), html: chapterHtml(ch.body), coverMediaId: cover });
			run.progress(3, 3);
			const rec = await addRecord(dir, { platform: "wechat-mp", chapter: i.chapter, title: ch.title, mode: "draft", result: "ok", detail: `草稿 ${id}` });
			void touchWork(job.workspace, job.work).catch(() => undefined);
			return { record: rec, mediaId: id };
		} catch (err) {
			return fail(err);
		}
	});

	jobs.register("publish.fanqie", async (job, run) => {
		const i = job.input as { chapter: number; draft?: boolean };
		const dir = workDir(job.workspace, job.work);
		const url = (await read()).fanqie?.url;
		if (!url) throw new Error("还没有填番茄的「新建章节」页面地址，请到发布页设置");
		const ch = await loadChapter(dir, i.chapter);
		const m = /第\s*(\d+)\s*章\s*(.*)$/.exec(ch.title);
		run.progress(0, 1, "填写章节");
		let detail: string;
		try {
			const r = await fillChapter(browser, { url, number: i.chapter, title: (m?.[2] ?? "").trim() || ch.title, body: ch.body, draft: i.draft === true });
			run.signal.throwIfAborted();
			if (!r.ok) throw new Error(r.reason === "login" ? "番茄后台需要登录：请先在发布页扫码登录" : `${r.note ?? "填写失败"}（页面可能改版了）`);
			if (i.draft && !r.draftSaved) throw new Error("内容已填好，但没有找到「存草稿」按钮，请在浏览器里手动保存");
			detail = i.draft ? `已存草稿，${r.words} 字` : `已填好，${r.words} 字，等你检查后点发布`;
		} catch (err) {
			await addRecord(dir, { platform: "fanqie", chapter: i.chapter, title: ch.title, mode: i.draft ? "draft" : "fill", result: "failed", detail: err instanceof Error ? err.message : String(err) });
			throw err;
		}
		await addRecord(dir, { platform: "fanqie", chapter: i.chapter, title: ch.title, mode: i.draft ? "draft" : "fill", result: "ok", detail });
		return { note: detail };
	});

	// ---------- tools ----------

	const reply = (text: string) => ({ content: [{ type: "text" as const, text }], details: {} });
	const resolveWork = async (cwd: string, name: unknown) => {
		const workspace = await workspaceContaining(ctx, cwd);
		const work = await getWork(workspace, str(name, "work"));
		return { workspace, work, dir: workDir(workspace, work.name) };
	};
	const runTool = async (kind: (typeof PUBLISH_KINDS)[number], cwd: string, p: { work: string; chapter: number; cover?: string; again?: boolean; draft?: boolean }, signal: AbortSignal | undefined) => {
		const w = await resolveWork(cwd, p.work);
		const sent = lastSent(await listRecords(w.dir), kind === "publish.wechat" ? "wechat-mp" : "fanqie", p.chapter);
		if (sent && !p.again) return reply(`第 ${p.chapter} 章已经在 ${new Date(sent.at).toLocaleString()} 发过（${sent.detail ?? ""}）。要再发一次请带上 again: true。`);
		const job = jobs.enqueue({ workspace: w.workspace, work: w.work.name, kind, category: "publish", title: kind === "publish.wechat" ? `公众号草稿：第 ${p.chapter} 章` : `番茄填稿：第 ${p.chapter} 章`, input: { chapter: p.chapter, cover: p.cover, draft: p.draft === true } });
		try {
			const done = await jobs.wait(job.id, signal);
			if (done.status !== "done") throw new Error(done.error ?? done.status);
			return reply(kind === "publish.wechat" ? `第 ${p.chapter} 章的公众号草稿已建好，请到公众号后台检查并群发。` : `第 ${p.chapter} 章已填进番茄后台，请检查后自己点发布。`);
		} catch (err) {
			try {
				jobs.cancel(job.id);
			} catch {
				// already over
			}
			throw err;
		}
	};
	ctx.tools.register({
		name: "publish_wechat_draft",
		label: "公众号草稿",
		description: "Create a WeChat Official Account DRAFT from a novel chapter (it is never sent out; the user sends it from the account's backend). Needs AppID/AppSecret saved in the studio's Publish page and a cover image path inside the work folder.",
		parameters: Type.Object({ work: Type.String(), chapter: Type.Number(), cover: Type.String({ description: "Cover image path, relative to the work folder" }), again: Type.Optional(Type.Boolean()) }),
		execute: (_id, p, signal, _u, tctx) => runTool("publish.wechat", tctx.cwd, p, signal),
	});
	ctx.tools.register({
		name: "publish_fanqie_fill",
		label: "番茄填稿",
		description: "Fill a chapter into the Fanqie writer backend's new-chapter page in the built-in browser; with draft=true also press save-draft. It never presses publish; the user does. The page address is saved in the studio's Publish page and the user must have signed in there (QR code).",
		parameters: Type.Object({ work: Type.String(), chapter: Type.Number(), draft: Type.Optional(Type.Boolean()), again: Type.Optional(Type.Boolean()) }),
		execute: (_id, p, signal, _u, tctx) => runTool("publish.fanqie", tctx.cwd, p, signal),
	});
}

export type { PublishRecord };
