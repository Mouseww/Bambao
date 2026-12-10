import { chapterContext, type NovelDeps } from "./chapter.ts";
import { joinChapter, normalizeBody, splitChapter } from "./format.ts";
import { parseJson, str } from "./json.ts";
import { type ReviewIssue, backupChapter, listChapters, readChapter, writeChapter } from "./model.ts";
import { FIX_SYSTEM, POLISH_SYSTEM, REVIEW_SYSTEM, SELECTION_SYSTEM } from "./prompts.ts";

const MAX_REVIEW_CHARS = 9000;

function readIssues(raw: string): ReviewIssue[] | undefined {
	const j = parseJson<{ issues?: unknown }>(raw);
	if (!j || typeof j !== "object" || !Array.isArray(j.issues)) return undefined;
	return j.issues.flatMap((i): ReviewIssue[] => {
		const o = i as Record<string, unknown>;
		const desc = str(o?.desc, 600);
		if (!desc) return [];
		const severity = o.severity === "high" || o.severity === "low" ? o.severity : "medium";
		const quote = str(o.quote, 200);
		return [{ severity, type: str(o.type, 20) || "其他", desc, ...(quote ? { quote } : {}) }];
	});
}

export interface ReviewReport {
	chapter: number;
	title: string;
	issues: ReviewIssue[];
	/** The editor's answer could not be read. */
	failed?: boolean;
}

/**
 * Reviews chapters in order, each against the book's facts and what came before it. The issues are saved with the
 * chapter so the page can show them and offer a fix.
 */
export async function reviewChapters(deps: NovelDeps, o: { from?: number; to?: number }): Promise<ReviewReport[]> {
	const all = await listChapters(deps.dir);
	const todo = all.filter((c) => c.number >= (o.from ?? 1) && c.number <= (o.to ?? Infinity));
	const out: ReviewReport[] = [];
	for (const [i, c] of todo.entries()) {
		deps.signal?.throwIfAborted();
		deps.progress?.(i, todo.length, c.title);
		const r = await readChapter(deps.dir, c.number);
		if (!r) continue;
		const context = await chapterContext(deps, c.number);
		const text = r.text.length > MAX_REVIEW_CHARS ? `${r.text.slice(0, MAX_REVIEW_CHARS)}\n（后面的内容省略）` : r.text;
		const issues = readIssues(await deps.llm({ system: REVIEW_SYSTEM, prompt: `${context}\n\n# 要审的章节（第 ${c.number} 章）\n${text}`, signal: deps.signal }));
		if (!issues) {
			out.push({ chapter: c.number, title: c.title, issues: [], failed: true });
			continue;
		}
		await writeChapter(deps.dir, c.number, { issues: issues.length ? issues : undefined, status: !issues.length && r.meta.status === "draft" ? "reviewed" : r.meta.status });
		out.push({ chapter: c.number, title: c.title, issues });
	}
	deps.progress?.(todo.length, todo.length, "完成");
	return out;
}

/** Rewrites a chapter to answer its review issues (and an extra instruction), keeping a copy of the old text. */
export async function fixChapter(deps: NovelDeps, o: { number: number; instruction?: string }): Promise<void> {
	const r = await readChapter(deps.dir, o.number);
	if (!r) throw new Error("章节不存在");
	const list = (r.meta.issues ?? []).map((i, k) => `${k + 1}. [${i.severity}] ${i.type}：${i.desc}${i.quote ? `（原文：“${i.quote}”）` : ""}`).join("\n");
	if (!list && !o.instruction?.trim()) throw new Error("这一章没有审稿意见，也没有给修改要求");
	const context = await chapterContext(deps, o.number);
	deps.progress?.(0, 2, "按意见修改");
	const raw = await deps.llm({ system: FIX_SYSTEM, prompt: `${context}\n\n# 审稿意见\n${list || "（无）"}${o.instruction ? `\n\n# 额外要求\n${o.instruction}` : ""}\n\n# 原文\n${r.text}`, signal: deps.signal });
	const next = splitChapter(raw, o.number);
	if (!next.body || next.body.length < r.text.length * 0.4) throw new Error("模型返回的内容太短，已放弃这次修改");
	await backupChapter(deps.dir, o.number);
	await writeChapter(deps.dir, o.number, { text: joinChapter(next.hasHeading ? next.title : r.meta.title, normalizeBody(next.body)), title: next.hasHeading ? next.title : r.meta.title, issues: undefined, status: "draft", note: undefined });
	deps.progress?.(2, 2, "完成");
}

/** Takes the AI flavour out of a chapter. The old text is kept. */
export async function polishChapter(deps: NovelDeps, o: { number: number }): Promise<void> {
	const r = await readChapter(deps.dir, o.number);
	if (!r) throw new Error("章节不存在");
	deps.progress?.(0, 1, "去 AI 味");
	const raw = await deps.llm({ system: POLISH_SYSTEM, prompt: r.text, signal: deps.signal });
	const next = splitChapter(raw, o.number);
	if (!next.body || next.body.length < r.text.length * 0.6) throw new Error("模型返回的内容太短，已放弃这次修改");
	await backupChapter(deps.dir, o.number);
	await writeChapter(deps.dir, o.number, { text: joinChapter(next.hasHeading ? next.title : r.meta.title, normalizeBody(next.body)), title: next.hasHeading ? next.title : r.meta.title });
	deps.progress?.(1, 1, "完成");
}

/** The replacement for one selected paragraph; the caller puts it in. */
export async function rewriteSelection(deps: NovelDeps, o: { number: number; selection: string; mode: keyof typeof SELECTION_SYSTEM; instruction?: string }): Promise<string> {
	if (!o.selection.trim()) throw new Error("没有选中文字");
	const r = await readChapter(deps.dir, o.number);
	const at = r ? r.text.indexOf(o.selection) : -1;
	const around = r && at >= 0 ? `${r.text.slice(Math.max(0, at - 600), at)}【选中】${o.selection}【/选中】${r.text.slice(at + o.selection.length, at + o.selection.length + 400)}` : o.selection;
	const out = await deps.llm({ system: SELECTION_SYSTEM[o.mode], prompt: `${o.instruction ? `要求：${o.instruction}\n\n` : ""}上下文：\n${around}\n\n只处理【选中】里的内容。`, signal: deps.signal });
	return out.replace(/【\/?选中】/g, "").trim();
}
