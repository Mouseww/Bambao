import { join } from "node:path";
import { type Comic, type ComicCharacter, type Panel, comicDir, findPanel, inWork, loadComic, updateComic } from "./model.ts";
import { panelRects } from "./svg.ts";

/** Calls a method of the media plugin. */
export type MediaCall = (method: string, params: Record<string, unknown>) => Promise<unknown>;

interface Generated {
	files: { path: string }[];
	model: string;
}

export const NO_TEXT = "画面里不要出现任何文字、字母、对话气泡、字幕或水印";

export function characterPrompt(c: Comic, ch: ComicCharacter): string {
	return `${c.style.prompt}。角色设定图：${ch.name}，${ch.appearance || "（外貌由你按故事设定）"}。正面全身站姿，居中，纯白背景，光线均匀，表情自然。${NO_TEXT}。`;
}

/** What goes to the image model for one panel: the look, the picture content, who is in it, and what must not appear. */
export function panelPrompt(c: Comic, panel: Panel, withRefs: boolean): string {
	const who = panel.characters
		.map((id) => c.characters.find((x) => x.id === id))
		.filter((x): x is ComicCharacter => !!x)
		.map((x) => `${x.name}（${x.appearance || "外貌见参考图"}）`);
	return [
		`${c.style.prompt}。`,
		`${panel.shot}镜头：${panel.scene}。`,
		who.length ? `出场人物：${who.join("；")}。` : "",
		withRefs ? "人物的脸、发型和服装必须与参考图保持一致。" : "",
		`${NO_TEXT}。`,
	]
		.filter(Boolean)
		.join("");
}

/** Wide panels get a wide picture, tall ones a tall picture. The size is for OpenAI-style models, the ratio for the others. */
export function shapeFor(w: number, h: number): { aspectRatio: string; size: string } {
	const r = w / h;
	if (r > 1.25) return { aspectRatio: "16:9", size: "1536x1024" };
	if (r < 0.8) return { aspectRatio: "3:4", size: "1024x1536" };
	return { aspectRatio: "1:1", size: "1024x1024" };
}

export interface RenderDeps {
	dir: string;
	media: MediaCall;
	signal?: AbortSignal;
}

async function canEdit(media: MediaCall, model: string | undefined): Promise<boolean> {
	try {
		return ((await media("capabilities", { model })) as { edit?: boolean }).edit === true;
	} catch {
		return false;
	}
}

export async function renderCharacter(d: RenderDeps, id: string): Promise<{ path: string }> {
	const comic = await loadComic(d.dir);
	const ch = comic.characters.find((x) => x.id === id);
	if (!ch) throw new Error("角色不存在");
	if (!ch.appearance.trim()) throw new Error("先写一下这个角色的外貌，再生成设定图");
	d.signal?.throwIfAborted();
	const r = (await d.media("generate", {
		prompt: characterPrompt(comic, ch),
		model: comic.imageModel,
		aspectRatio: "3:4",
		size: "1024x1536",
		count: 1,
		saveDir: join(comicDir(d.dir), "characters"),
	})) as Generated;
	const file = r.files[0];
	if (!file) throw new Error("没有生成出图片");
	const path = inWork(d.dir, file.path);
	// A new picture is a new candidate: the user has to accept it again.
	await updateComic(d.dir, (c) => {
		const x = c.characters.find((k) => k.id === id);
		if (x) {
			x.refPath = path;
			x.locked = false;
		}
	});
	return { path };
}

export interface PanelResult {
	path: string;
	/** The reference pictures could not be used. */
	warning?: string;
}

export async function renderPanel(d: RenderDeps, panelId: string): Promise<PanelResult> {
	const comic = await loadComic(d.dir);
	const hit = findPanel(comic, panelId);
	if (!hit) throw new Error("这一格不存在");
	const { page, panel } = hit;
	const refs = panel.characters
		.map((id) => comic.characters.find((x) => x.id === id))
		.filter((x): x is ComicCharacter => !!x && x.locked && !!x.refPath)
		.map((x) => x.refPath!);
	let warning: string | undefined;
	let usedRefs: string[] = [];
	if (refs.length) {
		if (await canEdit(d.media, comic.imageModel)) usedRefs = refs.map((p) => join(d.dir, p));
		else warning = "当前图片模型不支持参考图，已只用文字描述人物，人物可能前后不一致";
	}
	const rects = panelRects(page.panels.length, 1200, 1700);
	const idx = page.panels.findIndex((p) => p.id === panelId);
	const r0 = rects[idx] ?? rects[0]!;
	const shape = shapeFor(r0.w, r0.h);
	d.signal?.throwIfAborted();
	try {
		const r = (await d.media("generate", {
			prompt: panelPrompt(comic, panel, usedRefs.length > 0),
			model: comic.imageModel,
			...shape,
			count: 1,
			saveDir: join(comicDir(d.dir), "panels", String(page.number).padStart(2, "0")),
			...(usedRefs.length ? { imagePaths: usedRefs } : {}),
		})) as Generated;
		const file = r.files[0];
		if (!file) throw new Error("没有生成出图片");
		const path = inWork(d.dir, file.path);
		await updateComic(d.dir, (c) => {
			const x = findPanel(c, panelId)?.panel;
			if (x) {
				x.imagePath = path;
				x.status = "done";
				x.error = undefined;
			}
		});
		return { path, warning };
	} catch (err) {
		const message = err instanceof Error ? err.message : String(err);
		if (!d.signal?.aborted)
			await updateComic(d.dir, (c) => {
				const x = findPanel(c, panelId)?.panel;
				if (x) {
					x.status = "failed";
					x.error = message;
				}
			});
		throw err;
	}
}
