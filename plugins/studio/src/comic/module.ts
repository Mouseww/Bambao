import { mkdir, readFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { Type } from "typebox";
import type { StudioJob } from "../jobs.ts";
import { splitChapter } from "../novel/format.ts";
import { str as clean } from "../novel/json.ts";
import { readChapter } from "../novel/model.ts";
import { type Rpc, type StudioRuntime, callLlm, str, workOf, workspaceContaining } from "../runtime.ts";
import { getWork, touchWork, workDir } from "../works.ts";
import { writeFileAtomic } from "../fsx.ts";
import { STYLE_PRESETS, type Comic, type ComicPage, type Panel, comicDir, inWork, loadComic, newId, renumber, updateComic } from "./model.ts";
import { renderCharacter, renderPanel, type MediaCall } from "./render.ts";
import { storyboard } from "./storyboard.ts";
import { pageSvg } from "./svg.ts";

export const COMIC_KINDS = ["comic.storyboard", "comic.character", "comic.panel"] as const;
type ComicKind = (typeof COMIC_KINDS)[number];

const TITLES: Record<ComicKind, (i: Record<string, unknown>) => string> = {
	"comic.storyboard": () => "拆分镜",
	"comic.character": (i) => `角色设定图：${String(i.name ?? "")}`.replace(/：$/, ""),
	"comic.panel": (i) => `渲染第 ${i.page} 页 · 第 ${i.index} 格`,
};

const IMG_MIME: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif" };
const opt = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);

export function setupComic(rt: StudioRuntime, rpc: Rpc): void {
	const { ctx, jobs } = rt;
	const media: MediaCall = async (method, params) => {
		try {
			return await ctx.callPlugin("media", method, params);
		} catch (err) {
			const m = err instanceof Error ? err.message : String(err);
			throw new Error(/pluginMethodNotFound|not found|未找到/i.test(m) ? "图片生成插件没有启用，请在「设置 › Bambao 插件」里打开 media" : m);
		}
	};
	const bump = (workspace: string, work: string) => void touchWork(workspace, work).catch(() => undefined);

	async function sourceText(dir: string, i: Record<string, unknown>): Promise<{ text: string; source: Comic["source"] }> {
		const n = typeof i.chapter === "number" ? i.chapter : Number(i.chapter);
		if (Number.isInteger(n) && n > 0) {
			const ch = await readChapter(dir, n);
			if (!ch) throw new Error(`第 ${n} 章还没有内容`);
			return { text: splitChapter(ch.text, n).body.slice(0, 9000), source: { type: "chapter", chapter: n } };
		}
		const text = opt(i.text);
		if (!text) throw new Error("请选一章，或贴一段故事");
		return { text: text.slice(0, 9000), source: { type: "text" } };
	}

	// ---------- job handlers ----------

	jobs.register("comic.storyboard", async (job, run) => {
		const i = job.input as Record<string, unknown>;
		const work = await getWork(job.workspace, job.work);
		const dir = workDir(job.workspace, work.name);
		const { loadNovel } = await import("../novel/model.ts");
		const model = (await loadNovel(dir)).settings.model;
		run.progress(0, 1, "拆分镜");
		const { text, source } = await sourceText(dir, i);
		const comic = await loadComic(dir);
		const r = await storyboard(dir, {
			text,
			pages: Math.max(1, Math.min(Number(i.pages) || 4, 20)),
			llm: callLlm(ctx, model),
			signal: run.signal,
			known: comic.characters,
			mode: i.mode === "append" ? "append" : "replace",
			guidance: opt(i.guidance),
		});
		await updateComic(dir, (c) => void (c.source = source));
		bump(job.workspace, job.work);
		return r;
	});
	jobs.register("comic.character", async (job, run) => {
		const dir = workDir(job.workspace, job.work);
		run.progress(0, 1, "生成设定图");
		const r = await renderCharacter({ dir, media, signal: run.signal }, str((job.input as Record<string, unknown>).id, "id"));
		bump(job.workspace, job.work);
		return r;
	});
	jobs.register("comic.panel", async (job, run) => {
		const dir = workDir(job.workspace, job.work);
		run.progress(0, 1, "出图");
		const r = await renderPanel({ dir, media, signal: run.signal }, str((job.input as Record<string, unknown>).panelId, "panelId"));
		bump(job.workspace, job.work);
		return r;
	});

	const enqueue = (workspace: string, work: string, kind: ComicKind, input: Record<string, unknown>, category: "text" | "image") => jobs.enqueue({ workspace, work, kind, category, title: TITLES[kind](input), input });

	/** One job per panel that has no picture yet (or all of them when `all`). */
	async function enqueuePage(workspace: string, work: string, dir: string, page: ComicPage, all: boolean): Promise<StudioJob[]> {
		const busy = new Set(jobs.list({ workspace, work }).filter((j) => (j.status === "queued" || j.status === "running") && j.kind === "comic.panel").map((j) => (j.input as { panelId?: string }).panelId));
		return page.panels
			.map((p, k) => ({ p, k }))
			.filter(({ p }) => !busy.has(p.id) && (all || p.status !== "done"))
			.map(({ p, k }) => enqueue(workspace, work, "comic.panel", { panelId: p.id, page: page.number, index: k + 1 }, "image"));
	}

	// ---------- rpc ----------

	rpc("comic.get", async (p) => {
		const w = await workOf(ctx, p);
		return { comic: await loadComic(w.dir), presets: STYLE_PRESETS };
	});
	rpc("comic.save", async (p) => {
		const w = await workOf(ctx, p);
		const patch = (p.patch ?? {}) as { style?: { preset?: string; prompt?: string }; imageModel?: string };
		const comic = await updateComic(w.dir, (c) => {
			if (patch.style) {
				if (typeof patch.style.preset === "string") c.style.preset = patch.style.preset.slice(0, 20);
				if (typeof patch.style.prompt === "string") c.style.prompt = patch.style.prompt.trim().slice(0, 600) || c.style.prompt;
			}
			if ("imageModel" in patch) c.imageModel = opt(patch.imageModel);
		});
		return { comic };
	});
	rpc("comic.character", async (p) => {
		const w = await workOf(ctx, p);
		const item = (p.item ?? {}) as Record<string, unknown>;
		const comic = await updateComic(w.dir, (c) => {
			const id = opt(item.id);
			if (p.action === "delete") {
				c.characters = c.characters.filter((x) => x.id !== id);
				for (const pg of c.pages) for (const pn of pg.panels) pn.characters = pn.characters.filter((x) => x !== id);
				return;
			}
			let ch = id ? c.characters.find((x) => x.id === id) : undefined;
			if (!ch) {
				ch = { id: newId(), name: "", appearance: "", locked: false };
				c.characters.push(ch);
			}
			if ("name" in item && clean(item.name, 40)) ch.name = clean(item.name, 40);
			if ("appearance" in item) ch.appearance = clean(item.appearance, 600);
			if (typeof item.locked === "boolean") ch.locked = item.locked && !!ch.refPath;
			if (!ch.name) throw new Error("角色需要名字");
		});
		return { comic };
	});
	rpc("comic.panel", async (p) => {
		const w = await workOf(ctx, p);
		const patch = (p.patch ?? {}) as Record<string, unknown>;
		const comic = await updateComic(w.dir, (c) => {
			const page = c.pages.find((x) => x.id === opt(p.pageId));
			if (!page) throw new Error("页不存在");
			if (p.action === "add") {
				const blank: Panel = { id: newId(), shot: "中景", scene: clean(patch.scene, 600) || "（描述这一格的画面）", characters: [], dialogue: [], status: "empty" };
				page.panels.push(blank);
				return;
			}
			const idx = page.panels.findIndex((x) => x.id === opt(p.panelId));
			if (idx < 0) throw new Error("这一格不存在");
			if (p.action === "delete") {
				page.panels.splice(idx, 1);
				return;
			}
			if (p.action === "move") {
				const to = Math.max(0, Math.min(page.panels.length - 1, Number(patch.to)));
				const [m] = page.panels.splice(idx, 1);
				page.panels.splice(to, 0, m!);
				return;
			}
			const pn = page.panels[idx]!;
			const sceneChanged = "scene" in patch && clean(patch.scene, 600) !== pn.scene;
			if ("shot" in patch) pn.shot = clean(patch.shot, 8) || pn.shot;
			if ("scene" in patch && clean(patch.scene, 600)) pn.scene = clean(patch.scene, 600);
			if (Array.isArray(patch.characters)) pn.characters = patch.characters.filter((x): x is string => typeof x === "string" && c.characters.some((k) => k.id === x));
			if (Array.isArray(patch.dialogue)) pn.dialogue = (patch.dialogue as Record<string, unknown>[]).flatMap((d) => (clean(d?.text, 120) ? [{ ...(clean(d.speaker, 40) ? { speaker: clean(d.speaker, 40) } : {}), text: clean(d.text, 120) }] : []));
			if ("caption" in patch) pn.caption = clean(patch.caption, 200) || undefined;
			// A changed scene no longer matches its picture, but the picture stays until the user redraws.
			void sceneChanged;
		});
		return { comic };
	});
	rpc("comic.page", async (p) => {
		const w = await workOf(ctx, p);
		const comic = await updateComic(w.dir, (c) => {
			if (p.action === "add") {
				c.pages.push({ id: newId(), number: 0, title: clean(p.title, 60), panels: [] });
			} else {
				const i = c.pages.findIndex((x) => x.id === opt(p.pageId));
				if (i < 0) throw new Error("页不存在");
				if (p.action === "delete") c.pages.splice(i, 1);
				else if (p.action === "move") {
					const to = Math.max(0, Math.min(c.pages.length - 1, Number(p.to)));
					const [m] = c.pages.splice(i, 1);
					c.pages.splice(to, 0, m!);
				} else if (p.action === "title") c.pages[i]!.title = clean(p.title, 60);
			}
			renumber(c);
		});
		return { comic };
	});
	rpc("comic.run", async (p) => {
		const w = await workOf(ctx, p);
		const kind = str(p.kind, "kind") as ComicKind;
		const input = (p.input ?? {}) as Record<string, unknown>;
		if (kind === "comic.storyboard") return { jobs: [enqueue(w.workspace, w.work.name, kind, input, "text")] };
		if (kind === "comic.character") {
			const c = (await loadComic(w.dir)).characters.find((x) => x.id === input.id);
			if (!c) throw new Error("角色不存在");
			return { jobs: [enqueue(w.workspace, w.work.name, kind, { ...input, name: c.name }, "image")] };
		}
		if (kind === "comic.panel") {
			const comic = await loadComic(w.dir);
			const page = comic.pages.find((x) => x.id === input.pageId);
			if (input.panelId) {
				const hit = comic.pages.flatMap((pg) => pg.panels.map((pn, k) => ({ pg, pn, k }))).find((x) => x.pn.id === input.panelId);
				if (!hit) throw new Error("这一格不存在");
				return { jobs: [enqueue(w.workspace, w.work.name, kind, { panelId: hit.pn.id, page: hit.pg.number, index: hit.k + 1 }, "image")] };
			}
			if (!page) throw new Error("页不存在");
			return { jobs: await enqueuePage(w.workspace, w.work.name, w.dir, page, input.all === true) };
		}
		throw new Error("不认识的任务");
	});
	rpc("comic.image", async (p) => {
		const w = await workOf(ctx, p);
		const rel = inWork(w.dir, str(p.path, "path"));
		const mime = IMG_MIME[extname(rel).toLowerCase()];
		if (!mime) throw new Error("不是图片文件");
		return { mimeType: mime, data: (await readFile(join(w.dir, rel))).toString("base64") };
	});
	rpc("comic.pageSvg", async (p) => {
		const w = await workOf(ctx, p);
		const comic = await loadComic(w.dir);
		const page = comic.pages.find((x) => x.id === str(p.pageId, "pageId"));
		if (!page) throw new Error("页不存在");
		return { svg: await pageSvg(w.dir, comic, page), width: 1200, height: 1700 };
	});
	rpc("comic.export", async (p) => {
		const w = await workOf(ctx, p);
		return { files: await exportSvg(w.dir) };
	});

	/** Writes every page as an SVG file under comic/export/. */
	async function exportSvg(dir: string): Promise<string[]> {
		const comic = await loadComic(dir);
		if (!comic.pages.length) throw new Error("还没有分镜");
		const out = join(comicDir(dir), "export");
		await mkdir(out, { recursive: true });
		const files: string[] = [];
		for (const page of comic.pages) {
			const file = join(out, `page-${String(page.number).padStart(2, "0")}.svg`);
			await writeFileAtomic(file, await pageSvg(dir, comic, page));
			files.push(file);
		}
		return files;
	}

	// ---------- tools ----------

	const resolveWork = async (cwd: string, name: unknown) => {
		const workspace = await workspaceContaining(ctx, cwd);
		const work = await getWork(workspace, str(name, "work"));
		return { workspace, work, dir: workDir(workspace, work.name) };
	};
	const runAndWait = async (workspace: string, work: string, js: StudioJob[], signal: AbortSignal | undefined) => {
		try {
			const done = await Promise.all(js.map((j) => jobs.wait(j.id, signal)));
			const bad = done.filter((j) => j.status !== "done");
			return { done, failed: bad.map((j) => `${j.title}：${j.error ?? j.status}`) };
		} catch (err) {
			for (const j of js)
				try {
					jobs.cancel(j.id);
				} catch {
					// finished already
				}
			throw err;
		}
	};
	const reply = (text: string, details?: unknown) => ({ content: [{ type: "text" as const, text }], details });

	ctx.tools.register({
		name: "comic_storyboard",
		label: "漫画分镜",
		description: "Turn a chapter (or a pasted story) into comic pages of panels, adding the characters that appear. Replaces existing pages unless mode is append. Needs no image model.",
		parameters: Type.Object({
			work: Type.String(),
			chapter: Type.Optional(Type.Number({ description: "Novel chapter number to adapt" })),
			text: Type.Optional(Type.String({ description: "A story to adapt, when no chapter is given" })),
			pages: Type.Optional(Type.Number({ description: "Roughly how many pages (default 4)" })),
			mode: Type.Optional(Type.Union([Type.Literal("replace"), Type.Literal("append")])),
			guidance: Type.Optional(Type.String()),
		}),
		async execute(_id, p, signal, _u, tctx) {
			const w = await resolveWork(tctx.cwd, p.work);
			const { failed } = await runAndWait(w.workspace, w.work.name, [enqueue(w.workspace, w.work.name, "comic.storyboard", { chapter: p.chapter, text: p.text, pages: p.pages, mode: p.mode, guidance: p.guidance }, "text")], signal);
			if (failed.length) throw new Error(failed.join("；"));
			const c = await loadComic(w.dir);
			return reply(`分镜完成：${c.pages.length} 页，${c.pages.reduce((n, pg) => n + pg.panels.length, 0)} 格；角色：${c.characters.map((x) => x.name).join("、")}。下一步给角色出设定图并确认，再渲染各页。`);
		},
	});

	ctx.tools.register({
		name: "comic_character_sheet",
		label: "角色设定图",
		description: "Draw the reference picture of a comic character (all characters without one when `character` is omitted). The picture must be accepted (locked) in the studio page before panels use it for consistency.",
		parameters: Type.Object({ work: Type.String(), character: Type.Optional(Type.String({ description: "Character name" })) }),
		async execute(_id, p, signal, _u, tctx) {
			const w = await resolveWork(tctx.cwd, p.work);
			const comic = await loadComic(w.dir);
			const targets = p.character ? comic.characters.filter((c) => c.name === p.character) : comic.characters.filter((c) => !c.refPath && c.appearance.trim());
			if (!targets.length) throw new Error(p.character ? `没有叫 ${p.character} 的角色` : "没有需要出设定图的角色");
			const { done, failed } = await runAndWait(w.workspace, w.work.name, targets.map((c) => enqueue(w.workspace, w.work.name, "comic.character", { id: c.id, name: c.name }, "image")), signal);
			const ok = done.filter((j) => j.status === "done").map((j) => (j.output as { path: string }).path);
			return reply(`${ok.length ? `已生成：\n${ok.map((x) => `- ${x}`).join("\n")}\n请在创作页确认（锁定）。` : "没有成功的。"}${failed.length ? `\n失败：${failed.join("；")}` : ""}`);
		},
	});

	ctx.tools.register({
		name: "comic_render_panel",
		label: "渲染漫画",
		description: "Draw the panels of a comic page (page number), or every page when none is given. Skips panels that already have a picture unless redo is true.",
		parameters: Type.Object({ work: Type.String(), page: Type.Optional(Type.Number()), redo: Type.Optional(Type.Boolean()) }),
		async execute(_id, p, signal, _u, tctx) {
			const w = await resolveWork(tctx.cwd, p.work);
			const comic = await loadComic(w.dir);
			const pages = p.page ? comic.pages.filter((x) => x.number === p.page) : comic.pages;
			if (!pages.length) throw new Error("没有这一页");
			const js: StudioJob[] = [];
			for (const pg of pages) js.push(...(await enqueuePage(w.workspace, w.work.name, w.dir, pg, p.redo === true)));
			if (!js.length) return reply("没有需要渲染的格子。");
			const { done, failed } = await runAndWait(w.workspace, w.work.name, js, signal);
			const warns = [...new Set(done.map((j) => (j.output as { warning?: string } | undefined)?.warning).filter(Boolean))];
			return reply(`渲染完成 ${done.filter((j) => j.status === "done").length}/${js.length} 格。${warns.length ? `\n注意：${warns.join("；")}` : ""}${failed.length ? `\n失败：${failed.join("；")}` : ""}`);
		},
	});

	ctx.tools.register({
		name: "comic_export",
		label: "导出漫画",
		description: "Compose every page (pictures, speech bubbles, captions) and write one SVG file per page under comic/export/. PNG, PDF and ZIP can be exported from the studio page.",
		parameters: Type.Object({ work: Type.String() }),
		async execute(_id, p, _s, _u, tctx) {
			const w = await resolveWork(tctx.cwd, p.work);
			const files = await exportSvg(w.dir);
			return reply(`已导出 ${files.length} 页：\n${files.map((f) => `- ${f}`).join("\n")}`);
		},
	});
}
