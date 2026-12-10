import { chmod, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Type } from "typebox";
import { inWork } from "../comic/model.ts";
import { readJson } from "../fsx.ts";
import { splitChapter } from "../novel/format.ts";
import { readChapter } from "../novel/model.ts";
import { type Rpc, type StudioRuntime, str, workOf, workspaceContaining } from "../runtime.ts";
import { getWork, touchWork, workDir } from "../works.ts";
import { FANQIE_WRITER_URL, fillPrompt, readOutcome } from "./fanqie.ts";
import { type PublishRecord, addRecord, lastSent, listRecords } from "./records.ts";
import { WechatClient, type WechatConfig, chapterHtml } from "./wechat.ts";

export const PUBLISH_KINDS = ["publish.wechat", "publish.fanqie"] as const;

interface Secrets {
	wechat?: WechatConfig;
	fanqie?: { book?: string };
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
	const view = (s: Secrets) => ({ wechat: s.wechat ? { appId: s.wechat.appId, appSecretMasked: mask(s.wechat.appSecret), author: s.wechat.author ?? "" } : undefined, fanqie: { book: s.fanqie?.book ?? "" } });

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
		const f = p.fanqie as { book?: unknown } | undefined;
		if (f) s.fanqie = { book: opt(f.book) };
		await write(s);
		return view(s);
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
		const job = jobs.enqueue({ workspace: w.workspace, work: w.work.name, kind, category: "publish", title: kind === "publish.wechat" ? `公众号草稿：第 ${chapter} 章` : `番茄填稿：第 ${chapter} 章`, input: { chapter, cover: opt(p.cover), digest: opt(p.digest) } });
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
		const i = job.input as { chapter: number };
		const dir = workDir(job.workspace, job.work);
		const book = (await read()).fanqie?.book || (await getWork(job.workspace, job.work)).title;
		const ch = await loadChapter(dir, i.chapter);
		run.progress(0, 1, "填写章节");
		const res = await ctx.runAgent({ cwd: job.workspace, name: `番茄填稿：${ch.title}`, access: "readonly", allowTools: ["browser_*"], prompt: fillPrompt({ book, title: ch.title.replace(/^第\d+章\s*/, "") || ch.title, number: i.chapter, body: ch.body }), signal: run.signal, timeoutMs: 10 * 60_000 });
		const out = res.status === "success" ? readOutcome(res.text) : ({ ok: false, reason: "other", note: res.error ?? "运行没有完成" } as const);
		await addRecord(dir, { platform: "fanqie", chapter: i.chapter, title: ch.title, mode: "fill", result: out.ok ? "ok" : "failed", detail: out.note });
		if (!out.ok) throw new Error(out.reason === "login" ? "番茄后台需要登录：请在浏览器里扫码登录后再试" : out.note);
		return { note: out.note, sessionId: res.sessionId };
	});

	// ---------- tools ----------

	const reply = (text: string) => ({ content: [{ type: "text" as const, text }], details: {} });
	const resolveWork = async (cwd: string, name: unknown) => {
		const workspace = await workspaceContaining(ctx, cwd);
		const work = await getWork(workspace, str(name, "work"));
		return { workspace, work, dir: workDir(workspace, work.name) };
	};
	const runTool = async (kind: (typeof PUBLISH_KINDS)[number], cwd: string, p: { work: string; chapter: number; cover?: string; again?: boolean }, signal: AbortSignal | undefined) => {
		const w = await resolveWork(cwd, p.work);
		const sent = lastSent(await listRecords(w.dir), kind === "publish.wechat" ? "wechat-mp" : "fanqie", p.chapter);
		if (sent && !p.again) return reply(`第 ${p.chapter} 章已经在 ${new Date(sent.at).toLocaleString()} 发过（${sent.detail ?? ""}）。要再发一次请带上 again: true。`);
		const job = jobs.enqueue({ workspace: w.workspace, work: w.work.name, kind, category: "publish", title: kind === "publish.wechat" ? `公众号草稿：第 ${p.chapter} 章` : `番茄填稿：第 ${p.chapter} 章`, input: { chapter: p.chapter, cover: p.cover } });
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
		description: `Open the Fanqie writer backend (${FANQIE_WRITER_URL}) in the built-in browser and fill a chapter into a new-chapter form, then stop. It never presses publish; the user does. The user must be signed in already.`,
		parameters: Type.Object({ work: Type.String(), chapter: Type.Number(), again: Type.Optional(Type.Boolean()) }),
		execute: (_id, p, signal, _u, tctx) => runTool("publish.fanqie", tctx.cwd, p, signal),
	});
}

export type { PublishRecord };
