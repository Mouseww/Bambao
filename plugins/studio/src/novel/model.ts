import { randomBytes } from "node:crypto";
import { mkdir, readFile, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import type { ModelRef } from "@bambao/protocol";
import { readJson, writeFileAtomic, writeJsonAtomic } from "../fsx.ts";

export const NOVEL_SCHEMA = 1;

export interface Character {
	id: string;
	name: string;
	/** 主角 / 配角 / 反派 ... */
	role: string;
	profile: string;
	relations: string;
	/** Where the character stands in the story right now. */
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
	/** The chapter that carried it out. */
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
	createdAt: number;
}

export interface NovelSettings {
	/** Words per chapter. */
	targetWords: number;
	/** How many of the latest chapters go into the prompt in full. */
	recentFull: number;
	/** Rough size of the whole context, in characters. */
	contextBudget: number;
	pov: string;
	model?: ModelRef;
	/** Run the editor pass on each draft. */
	review: boolean;
	/** Editor rejections before the draft is kept with a note. */
	maxRetries: number;
	steps: { summary: boolean; structure: boolean; foreshadow: boolean; plotNext: boolean };
}

export interface Novel {
	schemaVersion: number;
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
	/** Initialization stages that finished. */
	initDone: string[];
}

export const DEFAULT_NOVEL_SETTINGS: NovelSettings = {
	targetWords: 3000,
	recentFull: 3,
	contextBudget: 24000,
	pov: "第三人称限知",
	review: true,
	maxRetries: 2,
	steps: { summary: true, structure: true, foreshadow: true, plotNext: false },
};

export const blankNovel = (): Novel => ({
	schemaVersion: NOVEL_SCHEMA,
	premise: "",
	worldview: "",
	blueprint: "",
	style: "",
	volumes: [],
	characters: [],
	events: [],
	foreshadows: [],
	plots: [],
	settings: { ...DEFAULT_NOVEL_SETTINGS, steps: { ...DEFAULT_NOVEL_SETTINGS.steps } },
	initDone: [],
});

export const newId = (): string => randomBytes(4).toString("hex");

export type ChapterStatus = "draft" | "reviewed" | "final";

export interface ReviewIssue {
	severity: "high" | "medium" | "low";
	type: string;
	desc: string;
	quote?: string;
}

export interface ChapterMeta {
	number: number;
	title: string;
	status: ChapterStatus;
	words: number;
	summary?: string;
	updatedAt: number;
	/** Why a draft was kept even though the editor was not satisfied. */
	note?: string;
	issues?: ReviewIssue[];
}

/** Chinese text counts by characters; spaces and line breaks do not count. */
export function countWords(text: string): number {
	return text.replace(/\s+/g, "").length;
}

const pad = (n: number) => String(n).padStart(3, "0");

export const novelDir = (workDir: string) => join(workDir, "novel");
const novelFile = (workDir: string) => join(novelDir(workDir), "novel.json");
const chapterFile = (workDir: string, n: number) => join(novelDir(workDir), "chapters", `${pad(n)}.md`);
const metaFile = (workDir: string, n: number) => join(novelDir(workDir), "chapters", `${pad(n)}.meta.json`);
export const historyDir = (workDir: string) => join(novelDir(workDir), "chapters", ".history");

const locks = new Map<string, Promise<unknown>>();

/** Serialises read-modify-write of one work's novel.json, so two jobs never lose each other's changes. */
export function updateNovel(workDir: string, fn: (novel: Novel) => Novel | void | Promise<Novel | void>): Promise<Novel> {
	const prev = locks.get(workDir) ?? Promise.resolve();
	const run = async () => {
		const cur = await loadNovel(workDir);
		const next = (await fn(cur)) ?? cur;
		await writeJsonAtomic(novelFile(workDir), next);
		return next;
	};
	const result = prev.then(run, run);
	locks.set(workDir, result.catch(() => undefined));
	return result;
}

export async function loadNovel(workDir: string): Promise<Novel> {
	const raw = await readJson<Partial<Novel>>(novelFile(workDir), () => ({}));
	const base = blankNovel();
	return {
		...base,
		...raw,
		settings: { ...base.settings, ...(raw.settings ?? {}), steps: { ...base.settings.steps, ...(raw.settings?.steps ?? {}) } },
	};
}

export async function listChapters(workDir: string): Promise<ChapterMeta[]> {
	let names: string[];
	try {
		names = await readdir(join(novelDir(workDir), "chapters"));
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
		throw err;
	}
	const out: ChapterMeta[] = [];
	for (const name of names) {
		const m = /^(\d+)\.md$/.exec(name);
		if (!m) continue;
		const n = Number(m[1]);
		const meta = await readJson<ChapterMeta | null>(metaFile(workDir, n), () => null).catch(() => null);
		out.push(meta ?? { number: n, title: `第${n}章`, status: "draft", words: 0, updatedAt: 0 });
	}
	return out.sort((a, b) => a.number - b.number);
}

export async function readChapter(workDir: string, n: number): Promise<{ meta: ChapterMeta; text: string } | undefined> {
	let text: string;
	try {
		text = await readFile(chapterFile(workDir, n), "utf8");
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		throw err;
	}
	const meta = (await readJson<ChapterMeta | null>(metaFile(workDir, n), () => null).catch(() => null)) ?? { number: n, title: `第${n}章`, status: "draft" as const, words: countWords(text), updatedAt: 0 };
	return { meta, text };
}

export async function writeChapter(workDir: string, n: number, patch: { text?: string } & Partial<Omit<ChapterMeta, "number">>): Promise<ChapterMeta> {
	if (!Number.isInteger(n) || n < 1 || n > 99999) throw new Error("章节号不对");
	const cur = await readChapter(workDir, n);
	const text = patch.text ?? cur?.text ?? "";
	const { text: _t, ...rest } = patch;
	const meta: ChapterMeta = { ...(cur?.meta ?? { number: n, title: `第${n}章`, status: "draft" as const, words: 0, updatedAt: 0 }), ...rest, number: n, words: countWords(text), updatedAt: Date.now() };
	await mkdir(join(novelDir(workDir), "chapters"), { recursive: true });
	await writeFileAtomic(chapterFile(workDir, n), text);
	await writeJsonAtomic(metaFile(workDir, n), meta);
	return meta;
}

/** Keeps the old text of a chapter before it is rewritten. */
export async function backupChapter(workDir: string, n: number): Promise<void> {
	const cur = await readChapter(workDir, n);
	if (!cur) return;
	await writeFileAtomic(join(historyDir(workDir), `${pad(n)}-${Date.now()}.md`), cur.text);
}

export async function deleteChapter(workDir: string, n: number): Promise<void> {
	await backupChapter(workDir, n);
	await rm(chapterFile(workDir, n), { force: true });
	await rm(metaFile(workDir, n), { force: true });
}
