import { studio, type StudioJob } from "./api.ts";

/** Mirrors plugins/studio/src/comic/model.ts. */
export interface ComicCharacter {
	id: string;
	name: string;
	appearance: string;
	refPath?: string;
	locked: boolean;
}
export interface DialogueLine {
	speaker?: string;
	text: string;
}
export interface Panel {
	id: string;
	shot: string;
	scene: string;
	characters: string[];
	dialogue: DialogueLine[];
	caption?: string;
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
export interface Comic {
	style: { preset: string; prompt: string };
	characters: ComicCharacter[];
	pages: ComicPage[];
	imageModel?: string;
	source?: { type: "chapter" | "text"; chapter?: number };
}

export const SHOTS = ["远景", "全景", "中景", "近景", "特写"] as const;

export const comicApi = {
	get: (ws: string, work: string) => studio<{ comic: Comic; presets: Record<string, string> }>(ws, "comic.get", { work }),
	save: (ws: string, work: string, patch: Record<string, unknown>) => studio<{ comic: Comic }>(ws, "comic.save", { work, patch }),
	character: (ws: string, work: string, action: "upsert" | "delete", item: Record<string, unknown>) => studio<{ comic: Comic }>(ws, "comic.character", { work, action, item }),
	panel: (ws: string, work: string, pageId: string, action: "add" | "delete" | "move" | "edit", panelId: string | undefined, patch: Record<string, unknown> = {}) => studio<{ comic: Comic }>(ws, "comic.panel", { work, pageId, action, panelId, patch }),
	page: (ws: string, work: string, action: "add" | "delete" | "move" | "title", pageId?: string, extra: Record<string, unknown> = {}) => studio<{ comic: Comic }>(ws, "comic.page", { work, action, pageId, ...extra }),
	run: (ws: string, work: string, kind: "comic.storyboard" | "comic.character" | "comic.panel", input: Record<string, unknown>) => studio<{ jobs: StudioJob[] }>(ws, "comic.run", { work, kind, input }),
	image: (ws: string, work: string, path: string) => studio<{ mimeType: string; data: string }>(ws, "comic.image", { work, path }),
	pageSvg: (ws: string, work: string, pageId: string) => studio<{ svg: string; width: number; height: number }>(ws, "comic.pageSvg", { work, pageId }),
	exportSvg: (ws: string, work: string) => studio<{ files: string[] }>(ws, "comic.export", { work }),
};
