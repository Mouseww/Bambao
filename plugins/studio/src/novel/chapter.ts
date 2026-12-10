import { buildContext } from "./context.ts";
import { joinChapter, mostlyChinese, normalizeBody, splitChapter } from "./format.ts";
import { parseJson, str } from "./json.ts";
import {
	type Character,
	type ChapterMeta,
	type Foreshadow,
	type ReviewIssue,
	backupChapter,
	countWords,
	listChapters,
	loadNovel,
	newId,
	readChapter,
	updateNovel,
	writeChapter,
} from "./model.ts";
import { ABSTRACT_SYSTEM, EDITOR_SYSTEM, EXPAND_SYSTEM, FORESHADOW_SYSTEM, STRUCTURE_SYSTEM, TRIM_SYSTEM, WRITER_SYSTEM, editorPrompt, writerPrompt } from "./prompts.ts";

export interface Llm {
	(req: { system: string; prompt: string; signal?: AbortSignal }): Promise<string>;
}

export interface NovelDeps {
	/** works/<name> */
	dir: string;
	title: string;
	genre?: string;
	llm: Llm;
	signal?: AbortSignal;
	progress?: (done: number, total: number, note?: string) => void;
}

export interface ChapterResult {
	meta: ChapterMeta;
	retries: number;
	/** Steps after the writing that failed; the chapter itself is saved anyway. */
	warnings: string[];
}

const MAX_DRAFTS = 6;

export async function chapterContext(deps: NovelDeps, number: number, brief?: string): Promise<string> {
	const novel = await loadNovel(deps.dir);
	const chapters = await listChapters(deps.dir);
	const texts = new Map<number, string>();
	const recent = chapters.filter((c) => c.number < number).slice(-novel.settings.recentFull);
	for (const c of recent) {
		const r = await readChapter(deps.dir, c.number);
		if (r) texts.set(c.number, splitChapter(r.text, c.number).body);
	}
	return buildContext({ title: deps.title, genre: deps.genre, novel, chapters, textOf: (n) => texts.get(n), target: number, brief }).text;
}

interface Verdict {
	pass: boolean;
	issues: ReviewIssue[];
	feedback: string;
}

function readVerdict(raw: string): Verdict | undefined {
	const j = parseJson<{ pass?: unknown; issues?: unknown; feedback?: unknown }>(raw);
	if (!j || typeof j !== "object") return undefined;
	const issues = (Array.isArray(j.issues) ? j.issues : []).flatMap((i): ReviewIssue[] => {
		const o = i as Record<string, unknown>;
		const desc = str(o?.desc, 600);
		if (!desc) return [];
		const sev = o.severity === "high" || o.severity === "low" ? o.severity : "medium";
		return [{ severity: sev, type: str(o.type, 20) || "其他", desc, ...(str(o.quote, 200) ? { quote: str(o.quote, 200) } : {}) }];
	});
	const high = issues.some((i) => i.severity === "high");
	return { pass: j.pass === true && !high, issues, feedback: str(j.feedback, 1500) || issues.map((i) => `- ${i.desc}`).join("\n") };
}

/** Writes one chapter: draft, check, review, tidy, summarise, save, then update the book's records. */
export async function generateChapter(deps: NovelDeps, o: { number: number; brief?: string }): Promise<ChapterResult> {
	const { number } = o;
	const novel0 = await loadNovel(deps.dir);
	const s = novel0.settings;
	const extra = [s.steps.summary, s.steps.structure, s.steps.foreshadow, s.steps.plotNext].filter(Boolean).length;
	const total = 3 + extra;
	let done = 0;
	const step = (note: string) => deps.progress?.(done++, total, note);
	const llm: Llm = (r) => deps.llm({ ...r, signal: deps.signal });
	const warnings: string[] = [];

	step("整理上下文");
	const context = await chapterContext(deps, number, o.brief);

	let feedback = "";
	let retries = 0;
	let title = `第${number}章`;
	let body = "";
	let issues: ReviewIssue[] = [];
	let note: string | undefined;

	for (let draft = 0; draft < MAX_DRAFTS; draft++) {
		deps.signal?.throwIfAborted();
		step(draft === 0 ? "写作" : `重写（第 ${draft + 1} 稿）`);
		const raw = await llm({ system: WRITER_SYSTEM, prompt: writerPrompt(context, { number, targetWords: s.targetWords, pov: s.pov, brief: o.brief, feedback: feedback || undefined }) });
		deps.signal?.throwIfAborted();
		const parts = splitChapter(raw, number);
		// Format problems go back to the writer without bothering the editor.
		if (parts.number !== undefined && parts.number !== number) {
			feedback = `你写成了第 ${parts.number} 章，这一章必须是第 ${number} 章。`;
			retries++;
			continue;
		}
		if (!mostlyChinese(parts.body)) {
			feedback = "正文必须用中文写，不要夹杂大段英文。";
			retries++;
			continue;
		}
		title = parts.title;
		body = parts.body;

		// Length: adjust once either way, then take what comes.
		const words = countWords(body);
		if (words < s.targetWords * 0.7) {
			const longer = splitChapter(await llm({ system: EXPAND_SYSTEM, prompt: `目标约 ${s.targetWords} 字，现在只有 ${words} 字。\n\n${joinChapter(title, body)}` }), number);
			if (mostlyChinese(longer.body) && countWords(longer.body) > words) body = longer.body;
		} else if (words > s.targetWords * 1.35) {
			const shorter = splitChapter(await llm({ system: TRIM_SYSTEM, prompt: `目标约 ${s.targetWords} 字，现在有 ${words} 字。\n\n${joinChapter(title, body)}` }), number);
			if (mostlyChinese(shorter.body) && countWords(shorter.body) < words && countWords(shorter.body) > s.targetWords * 0.6) body = shorter.body;
		}

		if (!s.review) break;
		step("审稿");
		const verdict = readVerdict(await llm({ system: EDITOR_SYSTEM, prompt: editorPrompt(context, joinChapter(title, body), { number, brief: o.brief }) }));
		// An editor that cannot answer properly does not block the writer.
		if (!verdict || verdict.pass) {
			issues = verdict?.issues ?? [];
			break;
		}
		issues = verdict.issues;
		if (retries >= s.maxRetries) {
			note = `审稿未通过，已保留最后一稿：${verdict.feedback.replace(/\s+/g, " ").slice(0, 300)}`;
			break;
		}
		retries++;
		feedback = verdict.feedback;
	}
	if (!body) throw new Error("连续几稿都不合格（章节号或语言不对），已停止。请检查模型和提示。");

	deps.signal?.throwIfAborted();
	body = normalizeBody(body);
	const text = joinChapter(title, body);
	await backupChapter(deps.dir, number);
	const meta0 = await writeChapter(deps.dir, number, { text, title, status: "draft", issues: issues.length ? issues : undefined, note, summary: undefined });
	let meta = meta0;

	if (s.steps.summary) {
		step("摘要");
		try {
			const summary = (await llm({ system: ABSTRACT_SYSTEM, prompt: text })).trim().slice(0, 600);
			meta = await writeChapter(deps.dir, number, { summary });
		} catch (err) {
			if (deps.signal?.aborted) throw err;
			warnings.push(`摘要失败：${msg(err)}`);
		}
	}
	if (s.steps.structure) {
		step("更新角色和事件");
		try {
			await updateStructure(deps, number, text);
		} catch (err) {
			if (deps.signal?.aborted) throw err;
			warnings.push(`更新角色和事件失败：${msg(err)}`);
		}
	}
	if (s.steps.foreshadow) {
		step("伏笔");
		try {
			await trackForeshadows(deps, number, text);
		} catch (err) {
			if (deps.signal?.aborted) throw err;
			warnings.push(`伏笔跟踪失败：${msg(err)}`);
		}
	}
	if (s.steps.plotNext) {
		step("推演下一章");
		try {
			const { generatePlots } = await import("./plot.ts");
			await generatePlots(deps, { chapter: number + 1, count: 3 });
		} catch (err) {
			if (deps.signal?.aborted) throw err;
			warnings.push(`推演下一章失败：${msg(err)}`);
		}
	}
	deps.progress?.(total, total, "完成");
	return { meta, retries, warnings };
}

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

async function updateStructure(deps: NovelDeps, number: number, text: string): Promise<void> {
	const novel = await loadNovel(deps.dir);
	const known = `已有角色：${novel.characters.map((c) => c.name).join("、") || "（无）"}\n事件列表：\n${novel.events.filter((e) => e.status === "planned").map((e) => `- ${e.title}`).join("\n") || "（无）"}`;
	const raw = await deps.llm({ system: STRUCTURE_SYSTEM, prompt: `${known}\n\n# 第 ${number} 章\n${text}`, signal: deps.signal });
	const j = parseJson<{ characters?: unknown; newCharacters?: unknown; events?: unknown }>(raw);
	if (!j) throw new Error("回答不是 JSON");
	await updateNovel(deps.dir, (n) => {
		for (const c of Array.isArray(j.characters) ? j.characters : []) {
			const o = c as Record<string, unknown>;
			const hit = n.characters.find((x) => x.name === str(o.name, 60));
			if (hit && str(o.status, 200)) hit.status = str(o.status, 200);
		}
		for (const c of Array.isArray(j.newCharacters) ? j.newCharacters : []) {
			const o = c as Record<string, unknown>;
			const name = str(o.name, 60);
			if (!name || n.characters.some((x) => x.name === name)) continue;
			const ch: Character = { id: newId(), name, role: str(o.role, 20) || "配角", profile: str(o.profile, 800), relations: str(o.relations, 400), status: "" };
			n.characters.push(ch);
		}
		for (const e of Array.isArray(j.events) ? j.events : []) {
			const o = e as Record<string, unknown>;
			if (o.done !== true) continue;
			const hit = n.events.find((x) => x.status === "planned" && x.title === str(o.title, 120));
			if (hit) {
				hit.status = "done";
				hit.chapter = number;
			}
		}
	});
}

async function trackForeshadows(deps: NovelDeps, number: number, text: string): Promise<void> {
	const novel = await loadNovel(deps.dir);
	const open = novel.foreshadows.filter((f) => f.status === "open");
	const list = open.length ? open.map((f) => `- id=${f.id} ${f.title}：${f.detail}`).join("\n") : "（无）";
	const raw = await deps.llm({ system: FORESHADOW_SYSTEM, prompt: `待回收的伏笔：\n${list}\n\n# 第 ${number} 章\n${text}`, signal: deps.signal });
	const j = parseJson<{ planted?: unknown; resolved?: unknown }>(raw);
	if (!j) throw new Error("回答不是 JSON");
	await updateNovel(deps.dir, (n) => {
		for (const r of Array.isArray(j.resolved) ? j.resolved : []) {
			const o = r as Record<string, unknown>;
			const hit = n.foreshadows.find((f) => f.id === str(o.id, 20) && f.status === "open");
			if (hit) {
				hit.status = "resolved";
				hit.resolvedChapter = number;
				const why = str(o.note, 300);
				if (why) hit.detail = `${hit.detail}（回收：${why}）`;
			}
		}
		for (const p of Array.isArray(j.planted) ? j.planted : []) {
			const o = p as Record<string, unknown>;
			const title = str(o.title, 80);
			if (!title || n.foreshadows.some((f) => f.title === title && f.plantedChapter === number)) continue;
			const exp = typeof o.expectedChapter === "number" ? Math.floor(o.expectedChapter) : undefined;
			const f: Foreshadow = { id: newId(), title, detail: str(o.detail, 400), plantedChapter: number, ...(exp && exp > number ? { expectedChapter: exp } : {}), status: "open" };
			n.foreshadows.push(f);
		}
	});
}

