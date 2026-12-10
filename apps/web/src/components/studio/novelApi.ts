import type { ModelRef } from "@bambao/protocol";
import { studio, type StudioJob } from "./api.ts";

/** Mirrors plugins/studio/src/novel/model.ts; the plugin is the source of truth. */
export interface Character {
	id: string;
	name: string;
	role: string;
	profile: string;
	relations: string;
	status: string;
}
export interface Volume {
	id: string;
	title: string;
	summary: string;
	startChapter?: number;
	endChapter?: number;
}
export interface NovelEvent {
	id: string;
	order: number;
	volumeId?: string;
	title: string;
	summary: string;
	chapter?: number;
	status: "planned" | "done";
}
export interface Foreshadow {
	id: string;
	title: string;
	detail: string;
	plantedChapter?: number;
	expectedChapter?: number;
	resolvedChapter?: number;
	status: "open" | "resolved" | "dropped";
}
export interface PlotOption {
	id: string;
	chapter: number;
	text: string;
	score?: number;
	verdict?: string;
	selected?: boolean;
}
export interface NovelSettings {
	targetWords: number;
	recentFull: number;
	contextBudget: number;
	pov: string;
	model?: ModelRef;
	review: boolean;
	maxRetries: number;
	steps: { summary: boolean; structure: boolean; foreshadow: boolean; plotNext: boolean };
}
export interface Novel {
	premise: string;
	worldview: string;
	blueprint: string;
	style: string;
	volumes: Volume[];
	characters: Character[];
	events: NovelEvent[];
	foreshadows: Foreshadow[];
	plots: PlotOption[];
	settings: NovelSettings;
	initDone: string[];
}
export interface ReviewIssue {
	severity: "high" | "medium" | "low";
	type: string;
	desc: string;
	quote?: string;
}
export interface ChapterMeta {
	number: number;
	title: string;
	status: "draft" | "reviewed" | "final";
	words: number;
	summary?: string;
	updatedAt: number;
	note?: string;
	issues?: ReviewIssue[];
}

export type NovelEditKind = "character" | "event" | "foreshadow" | "volume";
export type NovelJobKind = "novel.init" | "novel.chapter" | "novel.batch" | "novel.plot" | "novel.review" | "novel.fix" | "novel.polish";

export const novelApi = {
	get: (ws: string, work: string) => studio<{ novel: Novel; chapters: ChapterMeta[] }>(ws, "novel.get", { work }),
	save: (ws: string, work: string, patch: Record<string, unknown>) => studio<{ novel: Novel }>(ws, "novel.save", { work, patch }),
	edit: (ws: string, work: string, kind: NovelEditKind, action: "upsert" | "delete", item: Record<string, unknown>) => studio<{ id?: string; novel: Novel }>(ws, "novel.edit", { work, kind, action, item }),
	chapter: (ws: string, work: string, number: number) => studio<{ chapter: { meta: ChapterMeta; text: string } | null }>(ws, "chapter.get", { work, number }),
	saveChapter: (ws: string, work: string, number: number, patch: { text?: string; title?: string; status?: ChapterMeta["status"] }) => studio<{ meta: ChapterMeta }>(ws, "chapter.save", { work, number, ...patch }),
	deleteChapter: (ws: string, work: string, number: number) => studio<{ ok: boolean }>(ws, "chapter.delete", { work, number }),
	run: (ws: string, work: string, kind: NovelJobKind, input: Record<string, unknown> = {}) => studio<{ job: StudioJob }>(ws, "novel.run", { work, kind, input }),
	selectPlot: (ws: string, work: string, id: string) => studio<{ novel: Novel }>(ws, "plot.select", { work, id }),
	editPlot: (ws: string, work: string, id: string, text: string) => studio<{ novel: Novel }>(ws, "plot.edit", { work, id, text }),
	deletePlot: (ws: string, work: string, id: string) => studio<{ novel: Novel }>(ws, "plot.delete", { work, id }),
	rewrite: (ws: string, work: string, number: number, selection: string, mode: "rewrite" | "expand" | "polish" | "rephrase") => studio<{ text: string }>(ws, "selection.rewrite", { work, number, selection, mode }),
};
