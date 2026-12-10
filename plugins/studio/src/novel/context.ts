import type { ChapterMeta, Novel } from "./model.ts";

/** Chapters per summary group when `total` old chapters are folded: the further back, the coarser. */
export function groupSize(total: number): number {
	if (total < 10) return Math.floor(total / 2) + 1;
	if (total < 20) return Math.floor(total / 4) + 1;
	if (total < 30) return Math.floor(total / 6) + 1;
	if (total < 60) return Math.floor(total / 8) + 1;
	if (total < 120) return Math.floor(total / 10) + 1;
	return Math.floor(total / 20) + 1;
}

export interface ContextInput {
	title: string;
	genre?: string;
	novel: Novel;
	/** Meta (with summaries) of the chapters already written. */
	chapters: ChapterMeta[];
	/** Full text of chapters, looked up when a chapter is among the latest ones. */
	textOf: (n: number) => string | undefined;
	/** The chapter about to be written. */
	target: number;
	/** What this chapter is about, if the user said; used to pick the characters to show first. */
	brief?: string;
}

export interface BuiltContext {
	text: string;
	/** How many chapters went in as full text. */
	fullChapters: number;
	summaryGroups: number;
	trimmed: boolean;
}

const clip = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, n)}…`);

function characterBlock(novel: Novel, hint: string): string {
	if (!novel.characters.length) return "";
	const mentioned = (c: { name: string }) => (hint.includes(c.name) ? 0 : 1);
	const sorted = [...novel.characters].sort((a, b) => mentioned(a) - mentioned(b));
	const lines = sorted.map((c, i) => {
		const full = i < 8 || hint.includes(c.name);
		return `- ${c.name}（${c.role || "角色"}）${full ? `：${clip(c.profile, 300)}${c.relations ? ` 关系：${clip(c.relations, 120)}` : ""}` : ""}${c.status ? ` 当前：${clip(c.status, 80)}` : ""}`;
	});
	return `## 角色\n${lines.join("\n")}`;
}

/**
 * The text a writer needs before chapter `target`: the book's fixed facts first, then the story so far. Old chapters
 * are folded into summaries (older = coarser) and the latest ones come in full; when the budget is short, the story
 * so far shrinks, never the facts.
 */
export function buildContext(input: ContextInput): BuiltContext {
	const { novel, target } = input;
	const budget = Math.max(4000, novel.settings.contextBudget);

	const open = novel.foreshadows.filter((f) => f.status === "open");
	const upcoming = novel.events.filter((e) => e.status === "planned").sort((a, b) => a.order - b.order);
	const here = novel.events.filter((e) => e.chapter === target);
	const chosen = novel.plots.find((p) => p.chapter === target && p.selected);

	const fixed: string[] = [`# 《${input.title}》${input.genre ? `（${input.genre}）` : ""}`];
	if (novel.premise) fixed.push(`## 简介\n${clip(novel.premise, 1200)}`);
	if (novel.blueprint) fixed.push(`## 全书蓝图\n${clip(novel.blueprint, 2500)}`);
	if (novel.worldview) fixed.push(`## 世界观\n${clip(novel.worldview, 2500)}`);
	if (novel.style) fixed.push(`## 文风要求\n${clip(novel.style, 800)}`);
	const vol = novel.volumes.find((v) => (v.startChapter ?? 0) <= target && target <= (v.endChapter ?? Infinity));
	if (vol) fixed.push(`## 当前分卷：${vol.title}\n${clip(vol.summary, 600)}`);
	const chars = characterBlock(novel, `${input.brief ?? ""}${chosen?.text ?? ""}${here.map((e) => e.summary).join("")}`);
	if (chars) fixed.push(chars);
	const evs = [...here, ...upcoming.filter((e) => !here.includes(e)).slice(0, 3)];
	if (evs.length) fixed.push(`## 本章及接下来的事件\n${evs.map((e) => `- ${e.chapter === target ? "【本章】" : ""}${e.title}：${clip(e.summary, 200)}`).join("\n")}`);
	if (open.length) fixed.push(`## 待回收的伏笔\n${open.map((f) => `- ${f.title}${f.plantedChapter ? `（第${f.plantedChapter}章埋）` : ""}：${clip(f.detail, 120)}${f.expectedChapter ? ` 预计第${f.expectedChapter}章回收` : ""}`).join("\n")}`);
	if (chosen) fixed.push(`## 本章走向（已选定）\n${clip(chosen.text, 1500)}`);

	const fixedText = fixed.join("\n\n");
	const rest = Math.max(1500, budget - fixedText.length);

	const written = input.chapters.filter((c) => c.number < target).sort((a, b) => a.number - b.number);
	const recentN = Math.min(novel.settings.recentFull, written.length);
	const old = written.slice(0, written.length - recentN);
	const recent = written.slice(written.length - recentN);

	// Summaries get at most 40% of what is left; the latest chapters take the rest.
	const sumAllow = Math.floor(rest * 0.4);
	const size = groupSize(old.length);
	let trimmed = false;
	const renderSummaries = (cap: number): string[] => {
		const groups: string[] = [];
		for (let i = 0; i < old.length; i += size) {
			const part = old.slice(i, i + size);
			const body = part.map((c) => clip(c.summary || `（${c.title}，暂无摘要）`, cap)).join(" ");
			groups.push(`第${part[0]!.number}${part.length > 1 ? `–${part[part.length - 1]!.number}` : ""}章：${body}`);
		}
		return groups;
	};
	let groups = renderSummaries(400);
	if (groups.join("\n").length > sumAllow) {
		trimmed = true;
		groups = renderSummaries(80);
	}
	while (groups.length > 1 && groups.join("\n").length > sumAllow) groups.shift();
	const sumText = groups.length ? `## 前情摘要\n${groups.join("\n")}` : "";

	const fullAllow = Math.max(0, rest - sumText.length);
	const per = recent.length ? Math.floor(fullAllow / recent.length) : 0;
	const fulls: string[] = [];
	for (const c of recent) {
		const text = input.textOf(c.number) ?? c.summary ?? "";
		const cut = text.length > per;
		if (cut) trimmed = true;
		fulls.push(`### ${c.title}${cut ? "（只保留结尾部分）" : ""}\n${cut ? text.slice(-Math.max(200, per)) : text}`);
	}
	const fullText = fulls.length ? `## 最近的章节\n${fulls.join("\n\n")}` : "";

	return { text: [fixedText, sumText, fullText].filter(Boolean).join("\n\n"), fullChapters: recent.length, summaryGroups: groups.length, trimmed };
}
