import { randomBytes } from "node:crypto";
import { isAbsolute, join, relative, resolve } from "node:path";
import { readJson, writeJsonAtomic } from "../fsx.ts";

export const COMIC_SCHEMA = 1;

export interface ComicCharacter {
	id: string;
	name: string;
	/** What the character looks like, in words; goes into every prompt that shows them. */
	appearance: string;
	/** The reference picture, relative to the work folder. */
	refPath?: string;
	/** The user accepted the reference picture; panels use it from then on. */
	locked: boolean;
}

export interface DialogueLine {
	speaker?: string;
	text: string;
}

export type Shot = "远景" | "全景" | "中景" | "近景" | "特写";

export interface Panel {
	id: string;
	shot: string;
	scene: string;
	/** Character ids. */
	characters: string[];
	dialogue: DialogueLine[];
	caption?: string;
	/** Picture, relative to the work folder. */
	imagePath?: string;
	status: "empty" | "done" | "failed";
	error?: string;
}

export interface ComicPage {
	id: string;
	number: number;
	title: string;
	panels: Panel[];
}

export interface ComicStyle {
	preset: string;
	/** The words that fix the look: line, colour, mood. */
	prompt: string;
}

export interface Comic {
	schemaVersion: number;
	style: ComicStyle;
	characters: ComicCharacter[];
	pages: ComicPage[];
	/** "providerId/modelId" of the image model; empty means the default one. */
	imageModel?: string;
	/** Where the story came from, for the page header. */
	source?: { type: "chapter" | "text"; chapter?: number };
}

export const STYLE_PRESETS: Record<string, string> = {
	"国漫厚涂": "中国漫画风格，厚涂上色，层次分明的光影，细腻的人物面部，电影感构图",
	"日系黑白": "日式黑白漫画，G 笔线条，网点和排线表现明暗，高对比度，分镜感强",
	"水彩绘本": "柔和的水彩插画，淡雅的色彩，轻盈的笔触，温暖的氛围",
	"赛博霓虹": "赛博朋克漫画风格，霓虹色光，冷暖对比强烈，雨夜与金属质感",
	"Q 版": "Q 版可爱漫画风格，大头小身，圆润的线条，明快的配色，表情夸张",
};

export const blankComic = (): Comic => ({
	schemaVersion: COMIC_SCHEMA,
	style: { preset: "国漫厚涂", prompt: STYLE_PRESETS["国漫厚涂"]! },
	characters: [],
	pages: [],
});

export const newId = (): string => randomBytes(4).toString("hex");

export const comicDir = (workDir: string) => join(workDir, "comic");
const comicFile = (workDir: string) => join(comicDir(workDir), "comic.json");

const locks = new Map<string, Promise<unknown>>();

export async function loadComic(workDir: string): Promise<Comic> {
	const raw = await readJson<Partial<Comic>>(comicFile(workDir), () => ({}));
	return { ...blankComic(), ...raw, style: { ...blankComic().style, ...(raw.style ?? {}) } };
}

/** Serialises changes to one work's comic.json. */
export function updateComic(workDir: string, fn: (c: Comic) => Comic | void | Promise<Comic | void>): Promise<Comic> {
	const prev = locks.get(workDir) ?? Promise.resolve();
	const run = async () => {
		const cur = await loadComic(workDir);
		const next = (await fn(cur)) ?? cur;
		await writeJsonAtomic(comicFile(workDir), next);
		return next;
	};
	const result = prev.then(run, run);
	locks.set(workDir, result.catch(() => undefined));
	return result;
}

/** A path inside the work folder, stored relative; refuses anything that climbs out. */
export function inWork(workDir: string, path: string): string {
	const abs = isAbsolute(path) ? resolve(path) : resolve(workDir, path);
	const rel = relative(resolve(workDir), abs);
	if (rel.startsWith("..") || isAbsolute(rel)) throw new Error("文件不在作品文件夹里");
	return rel.replace(/\\/g, "/");
}

export function findPanel(c: Comic, panelId: string): { page: ComicPage; panel: Panel } | undefined {
	for (const page of c.pages) {
		const panel = page.panels.find((p) => p.id === panelId);
		if (panel) return { page, panel };
	}
	return undefined;
}

export const renumber = (c: Comic): void => c.pages.forEach((p, i) => (p.number = i + 1));
