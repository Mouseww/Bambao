import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Llm, type NovelDeps, generateChapter } from "../src/novel/chapter.ts";
import { buildContext, groupSize } from "../src/novel/context.ts";
import { editNovel, saveNovelFields } from "../src/novel/edit.ts";
import { chapterNumber, mostlyChinese, normalizeBody, splitChapter } from "../src/novel/format.ts";
import { INIT_STAGES, initNovel } from "../src/novel/init.ts";
import { balancedSlices, objectsOf, parseJson, salvageObjects } from "../src/novel/json.ts";
import { type ChapterMeta, blankNovel, countWords, listChapters, loadNovel, readChapter, updateNovel, writeChapter } from "../src/novel/model.ts";
import { generatePlots, selectPlot } from "../src/novel/plot.ts";
import { fixChapter, polishChapter, reviewChapters, rewriteSelection } from "../src/novel/review.ts";
import * as P from "../src/novel/prompts.ts";

let dir: string;
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "novel-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const cn = (n: number) => "他走进了雾里。".repeat(Math.ceil(n / 7)).slice(0, n);

/** A model that answers by which system prompt it was given. */
function fakeLlm(handlers: Partial<Record<string, (prompt: string, call: number) => string>>): Llm & { calls: { system: string; prompt: string }[] } {
	const counts = new Map<string, number>();
	const calls: { system: string; prompt: string }[] = [];
	const f = (async ({ system, prompt }: { system: string; prompt: string }) => {
		calls.push({ system, prompt });
		const key = Object.keys(handlers).find((k) => system === (P as unknown as Record<string, string>)[k]);
		if (!key) throw new Error(`unexpected prompt: ${system.slice(0, 20)}`);
		const n = (counts.get(key) ?? 0) + 1;
		counts.set(key, n);
		return handlers[key]!(prompt, n);
	}) as Llm & { calls: typeof calls };
	f.calls = calls;
	return f;
}

const deps = (llm: Llm, extra: Partial<NovelDeps> = {}): NovelDeps => ({ dir, title: "星轨", genre: "科幻", llm, ...extra });

describe("json tolerance", () => {
	it("reads JSON wrapped in prose and fences", () => {
		expect(parseJson('好的，结果如下：\n```json\n{"a": [1, 2], "b": "x}"}\n```\n以上。')).toEqual({ a: [1, 2], b: "x}" });
		expect(parseJson("<think>想一想 {x}</think>{\"ok\":true}")).toEqual({ ok: true });
		expect(parseJson("没有 json")).toBeUndefined();
	});
	it("finds balanced slices and ignores braces inside strings", () => {
		expect(balancedSlices('a {"k": "}{"} b [1,[2]]')).toEqual(['{"k": "}{"}', "[1,[2]]"]);
	});
	it("salvages complete objects from a cut-off array", () => {
		const cut = '{"events": [{"title": "a", "summary": "x"}, {"title": "b"}, {"title": "c", "summ';
		expect(salvageObjects(cut, "events")).toEqual([{ title: "a", summary: "x" }, { title: "b" }]);
		expect(objectsOf(cut, "events")).toHaveLength(2);
		expect(objectsOf('[{"title":"z"}]', "events")).toEqual([{ title: "z" }]);
		expect(objectsOf('{"events":[{"title":"y"}]}', "events")).toEqual([{ title: "y" }]);
	});
	it("skips a broken object in the middle", () => {
		expect(salvageObjects('[{"a":1}, {"b": }, {"c":3}]')).toEqual([{ a: 1 }, { c: 3 }]);
	});
});

describe("format", () => {
	it("reads chapter numbers in digits and Chinese", () => {
		expect(chapterNumber("12")).toBe(12);
		expect(chapterNumber("十二")).toBe(12);
		expect(chapterNumber("一百零五")).toBe(105);
		expect(chapterNumber("二十")).toBe(20);
		expect(chapterNumber("十")).toBe(10);
		expect(chapterNumber("abc")).toBeNaN();
	});
	it("splits heading and body", () => {
		expect(splitChapter("# 第三章：断轨\n\n正文一\n\n正文二", 3)).toMatchObject({ number: 3, title: "第3章 断轨", body: "正文一\n\n正文二", hasHeading: true });
		expect(splitChapter("第 7 章\n正文", 7)).toMatchObject({ number: 7, title: "第7章" });
		expect(splitChapter("没有标题的正文", 5)).toMatchObject({ title: "第5章", hasHeading: false, body: "没有标题的正文" });
	});
	it("turns straight quotes into curly pairs and tidies blank lines", () => {
		expect(normalizeBody('他说："走吧。" 她说："好。"\n\n\n\n后面  ')).toBe("他说：“走吧。” 她说：“好。”\n\n后面");
	});
	it("tells Chinese from other text", () => {
		expect(mostlyChinese("这是一段很长的中文叙述，里面夹着一个 OK，其余全是汉字，所以应该算中文。")).toBe(true);
		expect(mostlyChinese("This is entirely English text with 一个字")).toBe(false);
		expect(mostlyChinese("")).toBe(false);
	});
});

describe("context", () => {
	const chapters = (n: number): ChapterMeta[] => Array.from({ length: n }, (_, i) => ({ number: i + 1, title: `第${i + 1}章`, status: "final" as const, words: 100, summary: `摘要${i + 1}`, updatedAt: 1 }));
	const novel = () => {
		const x = blankNovel();
		x.premise = "简介";
		x.blueprint = "蓝图";
		x.worldview = "世界观";
		x.characters = [
			{ id: "1", name: "林澜", role: "主角", profile: "舰长", relations: "", status: "在舰桥" },
			{ id: "2", name: "周牧", role: "配角", profile: "副官", relations: "", status: "" },
		];
		x.events = [
			{ id: "e1", order: 1, title: "信标消失", summary: "三号航道信标消失", chapter: 12, status: "planned" },
			{ id: "e2", order: 2, title: "拖船", summary: "不明拖船出现", status: "planned" },
		];
		x.foreshadows = [{ id: "f1", title: "旧星图", detail: "父亲留下", plantedChapter: 3, status: "open" }, { id: "f2", title: "已回收", detail: "", status: "resolved" }];
		return x;
	};
	const run = (n: number, target: number, budget?: number, brief?: string) => {
		const x = novel();
		if (budget) x.settings.contextBudget = budget;
		return buildContext({ title: "星轨", genre: "科幻", novel: x, chapters: chapters(n), textOf: (k) => `第${k}章正文`.repeat(50), target, brief });
	};

	it("groups old summaries coarser the more there are", () => {
		expect([5, 15, 25, 45, 100, 200].map(groupSize)).toEqual([3, 4, 5, 6, 11, 11]);
	});
	it("puts the fixed facts first, then summaries, then the latest chapters in full", () => {
		const c = run(10, 11);
		const iBlue = c.text.indexOf("全书蓝图");
		const iSum = c.text.indexOf("前情摘要");
		const iRecent = c.text.indexOf("最近的章节");
		expect(iBlue).toBeGreaterThan(-1);
		expect(iBlue).toBeLessThan(iSum);
		expect(iSum).toBeLessThan(iRecent);
		expect(c.fullChapters).toBe(3);
		expect(c.text).toContain("### 第10章");
		expect(c.text).not.toContain("### 第7章");
		expect(c.text).toContain("摘要1");
	});
	it("shows only open foreshadows and the event of this chapter", () => {
		const c = run(11, 12);
		expect(c.text).toContain("旧星图");
		expect(c.text).not.toContain("已回收");
		expect(c.text).toContain("【本章】信标消失");
	});
	it("has no history for the first chapter", () => {
		const c = run(0, 1);
		expect(c.text).not.toContain("前情摘要");
		expect(c.text).not.toContain("最近的章节");
	});
	it("lists characters named in the brief first", () => {
		const c = run(3, 4, undefined, "周牧登场");
		expect(c.text.indexOf("周牧")).toBeLessThan(c.text.indexOf("林澜"));
	});
	it("shrinks the story so far when the budget is tight but keeps the facts", () => {
		const long = (budget?: number) => {
			const x = novel();
			if (budget) x.settings.contextBudget = budget;
			const cs = chapters(60).map((c) => ({ ...c, summary: "很长的摘要".repeat(80) }));
			return buildContext({ title: "星轨", novel: x, chapters: cs, textOf: () => "字".repeat(8000), target: 61 });
		};
		const big = long();
		const small = long(4000);
		expect(small.text.length).toBeLessThan(big.text.length);
		expect(small.trimmed).toBe(true);
		expect(small.text).toContain("全书蓝图");
		expect(small.text).toContain("旧星图");
	});
});

describe("chapter loop", () => {
	const writer = (words: number, num = 1) => `第${num}章 断轨\n\n${cn(words)}`;
	const base = (over: Record<string, (p: string, n: number) => string> = {}) =>
		fakeLlm({
			WRITER_SYSTEM: () => writer(3000),
			EDITOR_SYSTEM: () => '{"pass": true, "issues": []}',
			ABSTRACT_SYSTEM: () => "林澜发现信标消失。",
			STRUCTURE_SYSTEM: () => '{"characters": [{"name": "林澜", "status": "起疑"}], "newCharacters": [{"name": "陆砚", "role": "配角", "profile": "星图师"}], "events": [{"title": "信标消失", "done": true}]}',
			FORESHADOW_SYSTEM: (_p, n) => (n === 1 ? '{"planted": [{"title": "四秒缺口", "detail": "信号早了四秒", "expectedChapter": 9}], "resolved": []}' : '{"planted": [], "resolved": []}'),
			...over,
		});

	beforeEach(async () => {
		await updateNovel(dir, (n) => {
			n.characters = [{ id: "c1", name: "林澜", role: "主角", profile: "舰长", relations: "", status: "" }];
			n.events = [{ id: "e1", order: 1, title: "信标消失", summary: "x", chapter: 1, status: "planned" }];
			n.foreshadows = [];
		});
	});

	it("writes, reviews, summarises and updates the records", async () => {
		const llm = base();
		const progress: string[] = [];
		const r = await generateChapter(deps(llm, { progress: (_d, _t, note) => note && progress.push(note) }), { number: 1, brief: "信标消失" });
		expect(r.retries).toBe(0);
		expect(r.warnings).toEqual([]);
		const saved = await readChapter(dir, 1);
		expect(saved?.meta).toMatchObject({ title: "第1章 断轨", status: "draft", summary: "林澜发现信标消失。" });
		expect(saved?.meta.words).toBeGreaterThan(2500);
		expect(saved?.text.startsWith("第1章 断轨\n\n")).toBe(true);
		const n = await loadNovel(dir);
		expect(n.characters.find((c) => c.name === "林澜")?.status).toBe("起疑");
		expect(n.characters.map((c) => c.name)).toContain("陆砚");
		expect(n.events[0]).toMatchObject({ status: "done", chapter: 1 });
		expect(n.foreshadows[0]).toMatchObject({ title: "四秒缺口", plantedChapter: 1, expectedChapter: 9, status: "open" });
		expect(progress).toEqual(expect.arrayContaining(["写作", "审稿", "摘要", "更新角色和事件", "伏笔"]));
		expect(llm.calls[0]!.prompt).toContain("信标消失");
	});

	it("sends editor feedback back to the writer and rewrites", async () => {
		const drafts: string[] = [];
		const llm = base({
			WRITER_SYSTEM: (p, n) => {
				drafts.push(p);
				return writer(3000);
			},
			EDITOR_SYSTEM: (_p, n) => (n === 1 ? '{"pass": false, "issues": [{"severity": "high", "type": "设定冲突", "desc": "舰长不该在这里"}], "feedback": "舰长不在舰桥"}' : '{"pass": true, "issues": []}'),
		});
		const r = await generateChapter(deps(llm), { number: 1 });
		expect(r.retries).toBe(1);
		expect(drafts[1]).toContain("舰长不在舰桥");
		expect(drafts[0]).not.toContain("舰长不在舰桥");
	});

	it("keeps the last draft with a note when the editor never agrees", async () => {
		const llm = base({ EDITOR_SYSTEM: () => '{"pass": false, "issues": [{"severity": "medium", "desc": "节奏慢"}], "feedback": "节奏慢"}' });
		const r = await generateChapter(deps(llm), { number: 1 });
		expect(r.retries).toBe(2);
		const saved = await readChapter(dir, 1);
		expect(saved?.meta.note).toContain("审稿未通过");
		expect(saved?.meta.issues).toHaveLength(1);
	});

	it("an editor answer that cannot be read does not block the chapter", async () => {
		const r = await generateChapter(deps(base({ EDITOR_SYSTEM: () => "我觉得挺好" })), { number: 1 });
		expect(r.retries).toBe(0);
		expect((await readChapter(dir, 1))?.meta.note).toBeUndefined();
	});

	it("rejects a wrong chapter number and non-Chinese drafts without calling the editor", async () => {
		let editorCalls = 0;
		const llm = base({
			WRITER_SYSTEM: (_p, n) => (n === 1 ? writer(3000, 9) : n === 2 ? `第1章 x\n\n${"hello world ".repeat(300)}` : writer(3000)),
			EDITOR_SYSTEM: () => (editorCalls++, '{"pass": true, "issues": []}'),
		});
		const r = await generateChapter(deps(llm), { number: 1 });
		expect(r.retries).toBe(2);
		expect(editorCalls).toBe(1);
	});

	it("gives up after too many unusable drafts", async () => {
		await expect(generateChapter(deps(base({ WRITER_SYSTEM: () => writer(3000, 9) })), { number: 1 })).rejects.toThrow("已停止");
	});

	it("expands a short draft and trims a long one once", async () => {
		const expand = base({ WRITER_SYSTEM: () => writer(1200), EXPAND_SYSTEM: () => writer(3000) });
		await generateChapter(deps(expand), { number: 1 });
		expect((await readChapter(dir, 1))?.meta.words).toBeGreaterThan(2500);
		const trim = base({ WRITER_SYSTEM: () => writer(6000, 2), TRIM_SYSTEM: () => writer(3200, 2) });
		await generateChapter(deps(trim), { number: 2 });
		expect((await readChapter(dir, 2))?.meta.words).toBeLessThan(3500);
	});

	it("a failing follow-up step becomes a warning, not a lost chapter", async () => {
		const r = await generateChapter(deps(base({ FORESHADOW_SYSTEM: () => "不是 json", ABSTRACT_SYSTEM: () => { throw new Error("摘要模型挂了"); } })), { number: 1 });
		expect(r.warnings.join()).toContain("摘要失败");
		expect(r.warnings.join()).toContain("伏笔跟踪失败");
		expect(await readChapter(dir, 1)).toBeDefined();
	});

	it("stops when aborted", async () => {
		const ac = new AbortController();
		const llm = base({ WRITER_SYSTEM: () => (ac.abort(), writer(3000)) });
		await expect(generateChapter(deps(llm, { signal: ac.signal }), { number: 1 })).rejects.toThrow();
	});

	it("keeps the old text in history when a chapter is rewritten", async () => {
		await generateChapter(deps(base()), { number: 1 });
		await generateChapter(deps(base({ WRITER_SYSTEM: () => writer(3000) })), { number: 1 });
		expect(readdirSync(join(dir, "novel", "chapters", ".history")).length).toBe(1);
	});

	it("writes the next chapter with the previous one's summary in view and the chosen plan", async () => {
		await generateChapter(deps(base()), { number: 1 });
		await updateNovel(dir, (n) => {
			n.plots = [{ id: "p", chapter: 2, text: "拖船出现并逼近", selected: true, createdAt: 1 }];
		});
		const llm = base({ WRITER_SYSTEM: () => writer(3000, 2) });
		await generateChapter(deps(llm), { number: 2 });
		const prompt = llm.calls[0]!.prompt;
		expect(prompt).toContain("### 第1章 断轨");
		expect(prompt).toContain("拖船出现并逼近");
		expect((await listChapters(dir)).map((c) => c.number)).toEqual([1, 2]);
	});
});

describe("initialization", () => {
	const world = JSON.stringify({ premise: "舰长追查信标", blueprint: "蓝图".repeat(50), worldview: "世界".repeat(50), style: "冷峻" });
	const volumes = JSON.stringify([{ title: "第一卷", summary: "起", startChapter: 1, endChapter: 40 }, { title: "第二卷", summary: "承", startChapter: 3, endChapter: 10 }]);
	const chars = JSON.stringify([{ name: "林澜", role: "主角", profile: "舰长" }, { name: "周牧", role: "配角", profile: "副官" }]);
	const ev = (k: number) => JSON.stringify({ events: Array.from({ length: k }, (_, i) => ({ title: `事件${i}`, summary: "s", chapter: i + 1 })) });
	const llm = (over: Record<string, (p: string, n: number) => string> = {}) => fakeLlm({ WORLD_SYSTEM: () => world, VOLUMES_SYSTEM: () => volumes, CHARACTERS_SYSTEM: () => chars, EVENTS_SYSTEM: () => ev(5), ...over });

	it("runs every stage in order and repairs volume ranges", async () => {
		const l = llm();
		const ran = await initNovel(deps(l), { idea: "一个关于信标的故事", chapters: 100 });
		expect(ran).toEqual([...INIT_STAGES]);
		const n = await loadNovel(dir);
		expect(n.premise).toBe("舰长追查信标");
		expect(n.volumes.map((v) => [v.startChapter, v.endChapter])).toEqual([[1, 40], [41, 100]]);
		expect(n.characters.map((c) => c.name)).toEqual(["林澜", "周牧"]);
		expect(n.events).toHaveLength(10);
		expect(new Set(n.events.map((e) => e.order)).size).toBe(10);
		expect(n.initDone).toEqual([...INIT_STAGES]);
	});

	it("can run from one stage or only one", async () => {
		await initNovel(deps(llm()), { idea: "x" });
		const l = llm();
		await initNovel(deps(l), { only: "characters" });
		expect(l.calls).toHaveLength(1);
		const l2 = llm();
		await initNovel(deps(l2), { from: "volumes" });
		expect(l2.calls.length).toBe(1 + 1 + 2);
	});

	it("asks for the idea when the book has none, and never calls the model", async () => {
		const l = llm();
		await expect(initNovel(deps(l), {})).rejects.toThrow("创意");
		expect(l.calls).toHaveLength(0);
	});

	it("refuses a later stage before the earlier one exists", async () => {
		await expect(initNovel(deps(llm()), { only: "volumes" })).rejects.toThrow("蓝图");
		await expect(initNovel(deps(llm()), { only: "events" })).rejects.toThrow("分卷");
	});

	it("tops up a thin event answer and salvages a cut-off one", async () => {
		const cut = '{"events": [{"title": "a", "summary": "1", "chapter": 2}, {"title": "b", "summary": "2", "chapter": 3}, {"title": "c", "summ';
		const l = llm({ EVENTS_SYSTEM: (p, n) => (p.includes("已经有这些事件") ? ev(6).replace(/事件/g, "补充") : cut) });
		await initNovel(deps(l), { idea: "x", chapters: 100 });
		const titles = (await loadNovel(dir)).events.map((e) => e.title);
		expect(titles).toContain("a");
		expect(titles).toContain("补充0");
	});

	it("keeps characters the user already made", async () => {
		await initNovel(deps(llm()), { idea: "x", only: "world" });
		await editNovel(dir, "character", "upsert", { name: "林澜", profile: "我自己写的" });
		await initNovel(deps(llm()), { only: "characters" });
		const c = (await loadNovel(dir)).characters.filter((x) => x.name === "林澜");
		expect(c).toHaveLength(1);
		expect(c[0]!.profile).toBe("我自己写的");
	});

	it("an unreadable world answer fails clearly and changes nothing", async () => {
		await expect(initNovel(deps(llm({ WORLD_SYSTEM: () => "抱歉我写不出来" })), { idea: "x" })).rejects.toThrow("蓝图");
		expect((await loadNovel(dir)).blueprint).toBe("");
	});
});

describe("plot deduction", () => {
	beforeEach(async () => {
		await updateNovel(dir, (n) => {
			n.blueprint = "蓝图";
		});
	});
	const mk = (judge: string) => fakeLlm({ PLOT_SYSTEM: (_p, n) => `方案文本${n}`, PLOT_JUDGE_SYSTEM: () => judge });

	it("writes several plans, scores them and selects the best", async () => {
		const made = await generatePlots(deps(mk('{"scores": [5, 9, 6], "best": 1, "reasons": ["一般", "好", "还行"]}')), { chapter: 3, count: 3 });
		expect(made).toHaveLength(3);
		const n = await loadNovel(dir);
		const plots = n.plots.filter((p) => p.chapter === 3);
		expect(plots.filter((p) => p.selected)).toHaveLength(1);
		expect(plots.find((p) => p.selected)?.text).toContain("方案文本");
		expect(plots.map((p) => p.score)).toEqual([5, 9, 6]);
		expect(plots[1]!.selected).toBe(true);
	});
	it("falls back to the first plan when the judge cannot be read", async () => {
		await generatePlots(deps(mk("评审写不出来")), { chapter: 2, count: 2 });
		const plots = (await loadNovel(dir)).plots;
		expect(plots[0]!.selected).toBe(true);
	});
	it("a plan the user picked survives regenerating; unpicked ones are replaced", async () => {
		await generatePlots(deps(mk('{"scores":[1,2],"best":0,"reasons":[]}')), { chapter: 2, count: 2 });
		const second = (await loadNovel(dir)).plots[1]!;
		await selectPlot(dir, second.id);
		await generatePlots(deps(mk('{"scores":[1,2],"best":0,"reasons":[]}')), { chapter: 2, count: 2 });
		const plots = (await loadNovel(dir)).plots;
		expect(plots).toHaveLength(3);
		expect(plots.filter((p) => p.selected)).toEqual([expect.objectContaining({ id: second.id })]);
	});
	it("fails when no plan could be written", async () => {
		const l = fakeLlm({ PLOT_SYSTEM: () => { throw new Error("下游挂了"); } });
		await expect(generatePlots(deps(l), { chapter: 2, count: 2 })).rejects.toThrow("没有生成出任何方案");
	});
});

describe("review, fix, polish, selection", () => {
	beforeEach(async () => {
		await writeChapter(dir, 1, { text: `第1章 开端\n\n${cn(600)}`, title: "第1章 开端", summary: "开端" });
		await writeChapter(dir, 2, { text: `第2章 断轨\n\n${cn(600)}`, title: "第2章 断轨" });
	});
	it("reviews each chapter in order and saves the issues on it", async () => {
		const l = fakeLlm({ REVIEW_SYSTEM: (p, n) => (n === 2 ? '{"issues": [{"severity": "high", "type": "设定冲突", "desc": "航道已停用", "quote": "他走"}]}' : '{"issues": []}') });
		const report = await reviewChapters(deps(l), {});
		expect(report.map((r) => r.issues.length)).toEqual([0, 1]);
		const metas = await listChapters(dir);
		expect(metas[0]!.status).toBe("reviewed");
		expect(metas[1]!.issues?.[0]).toMatchObject({ severity: "high", desc: "航道已停用" });
	});
	it("reports a chapter whose review could not be read, and changes nothing", async () => {
		const report = await reviewChapters(deps(fakeLlm({ REVIEW_SYSTEM: () => "没问题" })), { from: 2 });
		expect(report).toEqual([{ chapter: 2, title: "第2章 断轨", issues: [], failed: true }]);
	});
	it("fixes a chapter from its issues and clears them; the old text is kept", async () => {
		await writeChapter(dir, 2, { issues: [{ severity: "high", type: "设定冲突", desc: "航道已停用" }] });
		const l = fakeLlm({ FIX_SYSTEM: (p) => `第2章 断轨\n\n${cn(620)}` });
		await fixChapter(deps(l), { number: 2 });
		expect(l.calls[0]!.prompt).toContain("航道已停用");
		const r = await readChapter(dir, 2);
		expect(r?.meta.issues).toBeUndefined();
		expect(r?.meta.words).toBe(625);
		expect(readdirSync(join(dir, "novel", "chapters", ".history")).length).toBe(1);
	});
	it("fix needs issues or an instruction, and refuses a collapsed answer", async () => {
		await expect(fixChapter(deps(fakeLlm({})), { number: 2 })).rejects.toThrow("没有审稿意见");
		const l = fakeLlm({ FIX_SYSTEM: () => "第2章 断轨\n\n太短" });
		await expect(fixChapter(deps(l), { number: 2, instruction: "改" })).rejects.toThrow("太短");
		expect((await readChapter(dir, 2))?.meta.words).toBe(605);
	});
	it("polish rewrites the text and keeps the heading", async () => {
		const l = fakeLlm({ POLISH_SYSTEM: () => `第2章 断轨\n\n${cn(580)}` });
		await polishChapter(deps(l), { number: 2 });
		expect((await readChapter(dir, 2))?.meta).toMatchObject({ title: "第2章 断轨", words: 585 });
	});
	it("rewrites one selection with its surroundings and strips markers", async () => {
		const sel = (await readChapter(dir, 2))!.text.slice(30, 60);
		const l = fakeLlm({ SELECTION_SYSTEM: undefined as never });
		const llm = (async ({ system, prompt }: { system: string; prompt: string }) => {
			expect(system).toBe(P.SELECTION_SYSTEM.expand);
			expect(prompt).toContain("【选中】");
			return "【选中】新的一段【/选中】";
		}) as Llm;
		void l;
		expect(await rewriteSelection(deps(llm), { number: 2, selection: sel, mode: "expand" })).toBe("新的一段");
		await expect(rewriteSelection(deps(llm), { number: 2, selection: "  ", mode: "expand" })).rejects.toThrow("没有选中");
	});
});

describe("editing", () => {
	it("adds, changes and removes items, validating what it saves", async () => {
		const id = await editNovel(dir, "character", "upsert", { name: "林澜", role: "主角" });
		expect(id).toBeTruthy();
		await editNovel(dir, "character", "upsert", { id, status: "受伤" });
		let n = await loadNovel(dir);
		expect(n.characters[0]).toMatchObject({ name: "林澜", role: "主角", status: "受伤" });
		await expect(editNovel(dir, "character", "upsert", { role: "无名" })).rejects.toThrow("名字");
		await editNovel(dir, "event", "upsert", { title: "e1", chapter: "5" });
		await editNovel(dir, "event", "upsert", { title: "e2" });
		n = await loadNovel(dir);
		expect(n.events.map((e) => [e.title, e.order, e.chapter])).toEqual([["e1", 1, 5], ["e2", 2, undefined]]);
		await editNovel(dir, "foreshadow", "upsert", { title: "f", status: "bogus" });
		expect((await loadNovel(dir)).foreshadows[0]!.status).toBe("open");
		await editNovel(dir, "character", "delete", { id });
		expect((await loadNovel(dir)).characters).toEqual([]);
		await expect(editNovel(dir, "character", "delete", {})).rejects.toThrow("id");
	});
	it("saves book text and clamps settings", async () => {
		await saveNovelFields(dir, { premise: "p", settings: { targetWords: 999999, recentFull: -3, pov: " 第一人称 ", review: false, model: { provider: "g", id: "m" }, steps: { plotNext: true, bogus: true } } });
		const n = await loadNovel(dir);
		expect(n.premise).toBe("p");
		expect(n.settings).toMatchObject({ targetWords: 20000, recentFull: 0, pov: "第一人称", review: false, model: { provider: "g", id: "m" } });
		expect(n.settings.steps).toMatchObject({ plotNext: true, summary: true });
		await saveNovelFields(dir, { settings: { model: null } });
		expect((await loadNovel(dir)).settings.model).toBeUndefined();
	});
});

describe("storage", () => {
	it("counts Chinese words by characters", () => {
		expect(countWords("你好 世界\n再见")).toBe(6);
	});
	it("serialises concurrent updates", async () => {
		await Promise.all(Array.from({ length: 20 }, (_, i) => updateNovel(dir, (n) => void n.initDone.push(String(i)))));
		expect((await loadNovel(dir)).initDone).toHaveLength(20);
	});
	it("refuses a bad chapter number", async () => {
		await expect(writeChapter(dir, 0, { text: "x" })).rejects.toThrow("章节号");
		await expect(writeChapter(dir, 1.5, { text: "x" })).rejects.toThrow("章节号");
	});
});
