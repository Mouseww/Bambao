import { Type } from "typebox";
import { type NovelDeps } from "./chapter.ts";
import { generateChapter } from "./chapter.ts";
import { type EditKind, editNovel, saveNovelFields } from "./edit.ts";
import { INIT_STAGES, type InitStage, initNovel } from "./init.ts";
import { type Novel, deleteChapter, listChapters, loadNovel, readChapter, updateNovel, writeChapter } from "./model.ts";
import { editPlot, generatePlots, selectPlot } from "./plot.ts";
import { fixChapter, polishChapter, reviewChapters, rewriteSelection } from "./review.ts";
import type { StudioJob } from "../jobs.ts";
import { type Rpc, type StudioRuntime, callLlm, str, workOf, workspaceContaining } from "../runtime.ts";
import { getWork, touchWork, workDir } from "../works.ts";

const num = (v: unknown, what: string): number => {
	const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
	if (!Number.isInteger(n) || n < 1) throw new Error(`${what}不对`);
	return n;
};
const opt = (v: unknown): number | undefined => (v === undefined || v === null || v === "" ? undefined : num(v, "数字"));
const optStr = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);

export const NOVEL_KINDS = ["novel.init", "novel.chapter", "novel.batch", "novel.plot", "novel.review", "novel.fix", "novel.polish"] as const;
export type NovelJobKind = (typeof NOVEL_KINDS)[number];

const TITLES: Record<NovelJobKind, (i: Record<string, unknown>) => string> = {
	"novel.init": (i) => (i.only ? `初始化：${String(i.only)}` : "初始化全书设定"),
	"novel.chapter": (i) => `写第 ${i.number} 章`,
	"novel.batch": (i) => `连写 ${i.count} 章（从第 ${i.from} 章）`,
	"novel.plot": (i) => `推演第 ${i.chapter} 章`,
	"novel.review": () => "审查章节",
	"novel.fix": (i) => `按意见修改第 ${i.number} 章`,
	"novel.polish": (i) => `去 AI 味：第 ${i.number} 章`,
};

/** Builds what the pipeline functions need for one job. */
async function depsFor(rt: StudioRuntime, job: Pick<StudioJob, "workspace" | "work">, signal: AbortSignal, progress: NovelDeps["progress"]): Promise<NovelDeps> {
	const work = await getWork(job.workspace, job.work);
	const dir = workDir(job.workspace, work.name);
	const novel = await loadNovel(dir);
	return { dir, title: work.title, genre: work.genre || undefined, llm: callLlm(rt.ctx, novel.settings.model), signal, progress };
}

export function setupNovel(rt: StudioRuntime, rpc: Rpc): void {
	const { ctx, jobs } = rt;
	const bump = (workspace: string, work: string) => void touchWork(workspace, work).catch(() => undefined);

	// ---------- job handlers ----------

	jobs.register("novel.init", async (job, run) => {
		const i = job.input as Record<string, unknown>;
		const deps = await depsFor(rt, job, run.signal, run.progress);
		const ran = await initNovel(deps, { idea: optStr(i.idea), from: optStr(i.from) as InitStage | undefined, only: optStr(i.only) as InitStage | undefined, guidance: optStr(i.guidance), chapters: opt(i.chapters) });
		bump(job.workspace, job.work);
		return { stages: ran };
	});
	jobs.register("novel.chapter", async (job, run) => {
		const i = job.input as Record<string, unknown>;
		const deps = await depsFor(rt, job, run.signal, run.progress);
		const r = await generateChapter(deps, { number: num(i.number, "章节号"), brief: optStr(i.brief) });
		bump(job.workspace, job.work);
		return { chapter: r.meta.number, title: r.meta.title, words: r.meta.words, retries: r.retries, warnings: r.warnings };
	});
	jobs.register("novel.batch", async (job, run) => {
		const i = job.input as Record<string, unknown>;
		const from = num(i.from, "起始章");
		const count = Math.min(num(i.count, "章数"), 50);
		const written: number[] = [];
		const warnings: string[] = [];
		for (let k = 0; k < count; k++) {
			run.signal.throwIfAborted();
			const n = from + k;
			const deps = await depsFor(rt, job, run.signal, (d, t, note) => run.progress(k + (t ? d / t : 0), count, `第 ${n} 章${note ? ` · ${note}` : ""}`));
			// Each chapter must see the structure updates of the one before, so they are written one at a time.
			const r = await generateChapter(deps, { number: n });
			written.push(n);
			warnings.push(...r.warnings.map((w) => `第 ${n} 章：${w}`));
			bump(job.workspace, job.work);
		}
		return { written, warnings };
	});
	jobs.register("novel.plot", async (job, run) => {
		const i = job.input as Record<string, unknown>;
		const deps = await depsFor(rt, job, run.signal, run.progress);
		run.progress(0, 1, "推演");
		const made = await generatePlots(deps, { chapter: num(i.chapter, "章节号"), count: opt(i.count), guidance: optStr(i.guidance) });
		return { options: made.length };
	});
	jobs.register("novel.review", async (job, run) => {
		const i = job.input as Record<string, unknown>;
		const deps = await depsFor(rt, job, run.signal, run.progress);
		const report = await reviewChapters(deps, { from: opt(i.from), to: opt(i.to) });
		return { reviewed: report.length, issues: report.reduce((n, r) => n + r.issues.length, 0), high: report.reduce((n, r) => n + r.issues.filter((x) => x.severity === "high").length, 0) };
	});
	jobs.register("novel.fix", async (job, run) => {
		const i = job.input as Record<string, unknown>;
		const deps = await depsFor(rt, job, run.signal, run.progress);
		await fixChapter(deps, { number: num(i.number, "章节号"), instruction: optStr(i.instruction) });
		bump(job.workspace, job.work);
		return { chapter: i.number };
	});
	jobs.register("novel.polish", async (job, run) => {
		const i = job.input as Record<string, unknown>;
		const deps = await depsFor(rt, job, run.signal, run.progress);
		await polishChapter(deps, { number: num(i.number, "章节号") });
		bump(job.workspace, job.work);
		return { chapter: i.number };
	});

	const enqueue = (workspace: string, work: string, kind: NovelJobKind, input: Record<string, unknown>) =>
		jobs.enqueue({ workspace, work, kind, category: "text", title: TITLES[kind](input), input });

	// ---------- rpc for the page ----------

	rpc("novel.get", async (p) => {
		const w = await workOf(ctx, p);
		return { novel: await loadNovel(w.dir), chapters: await listChapters(w.dir) };
	});
	rpc("novel.save", async (p) => {
		const w = await workOf(ctx, p);
		await saveNovelFields(w.dir, (p.patch ?? {}) as Record<string, unknown>);
		ctx.notifyChanged();
		return { novel: await loadNovel(w.dir) };
	});
	rpc("novel.edit", async (p) => {
		const w = await workOf(ctx, p);
		const id = await editNovel(w.dir, str(p.kind, "kind") as EditKind, p.action === "delete" ? "delete" : "upsert", (p.item ?? {}) as Record<string, unknown>);
		ctx.notifyChanged();
		return { id, novel: await loadNovel(w.dir) };
	});
	rpc("chapter.get", async (p) => {
		const w = await workOf(ctx, p);
		return { chapter: (await readChapter(w.dir, num(p.number, "章节号"))) ?? null };
	});
	rpc("chapter.save", async (p) => {
		const w = await workOf(ctx, p);
		const n = num(p.number, "章节号");
		const status = p.status === "draft" || p.status === "reviewed" || p.status === "final" ? p.status : undefined;
		const meta = await writeChapter(w.dir, n, { ...(typeof p.text === "string" ? { text: p.text } : {}), ...(optStr(p.title) ? { title: optStr(p.title)! } : {}), ...(status ? { status } : {}) });
		bump(w.workspace, w.work.name);
		ctx.notifyChanged();
		return { meta };
	});
	rpc("chapter.delete", async (p) => {
		const w = await workOf(ctx, p);
		await deleteChapter(w.dir, num(p.number, "章节号"));
		ctx.notifyChanged();
		return { ok: true };
	});
	rpc("novel.run", async (p) => {
		const w = await workOf(ctx, p);
		const kind = str(p.kind, "kind") as NovelJobKind;
		if (!NOVEL_KINDS.includes(kind)) throw new Error("不认识的任务");
		const input = (p.input ?? {}) as Record<string, unknown>;
		if (kind === "novel.init" && input.only && !INIT_STAGES.includes(input.only as InitStage)) throw new Error("不认识的阶段");
		return { job: enqueue(w.workspace, w.work.name, kind, input) };
	});
	rpc("plot.select", async (p) => {
		const w = await workOf(ctx, p);
		await selectPlot(w.dir, str(p.id, "id"));
		ctx.notifyChanged();
		return { novel: await loadNovel(w.dir) };
	});
	rpc("plot.edit", async (p) => {
		const w = await workOf(ctx, p);
		await editPlot(w.dir, str(p.id, "id"), str(p.text, "text"));
		return { novel: await loadNovel(w.dir) };
	});
	rpc("plot.delete", async (p) => {
		const w = await workOf(ctx, p);
		await updateNovel(w.dir, (n: Novel) => {
			n.plots = n.plots.filter((x) => x.id !== str(p.id, "id"));
		});
		return { novel: await loadNovel(w.dir) };
	});
	rpc("selection.rewrite", async (p) => {
		const w = await workOf(ctx, p);
		const mode = p.mode === "expand" || p.mode === "polish" || p.mode === "rephrase" ? p.mode : "rewrite";
		const novel = await loadNovel(w.dir);
		const deps: NovelDeps = { dir: w.dir, title: w.work.title, genre: w.work.genre || undefined, llm: callLlm(ctx, novel.settings.model), signal: AbortSignal.timeout(5 * 60_000) };
		return { text: await rewriteSelection(deps, { number: num(p.number, "章节号"), selection: str(p.selection, "selection"), mode, instruction: optStr(p.instruction) }) };
	});

	// ---------- tools for the agent ----------

	const resolveWork = async (cwd: string, name: unknown) => {
		const workspace = await workspaceContaining(ctx, cwd);
		const work = await getWork(workspace, str(name, "work"));
		return { workspace, work, dir: workDir(workspace, work.name) };
	};
	/** Runs a job through the queue (so limits and the page's task list apply) and waits for it. */
	const runAndWait = async (workspace: string, work: string, kind: NovelJobKind, input: Record<string, unknown>, signal: AbortSignal | undefined) => {
		const job = enqueue(workspace, work, kind, input);
		try {
			const done = await jobs.wait(job.id, signal);
			if (done.status === "failed") throw new Error(done.error ?? "任务失败");
			if (done.status === "cancelled") throw new Error("任务已取消");
			return done;
		} catch (err) {
			if (signal?.aborted) {
				try {
					jobs.cancel(job.id);
				} catch {
					// already finished
				}
			}
			throw err;
		}
	};
	const reply = (text: string, details?: unknown) => ({ content: [{ type: "text" as const, text }], details });

	ctx.tools.register({
		name: "novel_overview",
		label: "小说概况",
		description: "Show a novel in the creation studio: premise, characters, volumes, open foreshadows, and the chapter list with status and word counts.",
		parameters: Type.Object({ work: Type.String({ description: "Work (folder) name under works/" }) }),
		annotations: { readOnlyHint: true },
		async execute(_id, p, _s, _u, tctx) {
			const w = await resolveWork(tctx.cwd, p.work);
			const n = await loadNovel(w.dir);
			const chapters = await listChapters(w.dir);
			const lines = [
				`《${w.work.title}》${w.work.genre ? `（${w.work.genre}）` : ""}`,
				n.premise && `简介：${n.premise}`,
				`初始化：${n.initDone.join("、") || "尚未初始化"}`,
				`角色 ${n.characters.length}：${n.characters.map((c) => c.name).join("、")}`,
				`分卷 ${n.volumes.length}，事件 ${n.events.length}（完成 ${n.events.filter((e) => e.status === "done").length}）`,
				`待回收伏笔：${n.foreshadows.filter((f) => f.status === "open").map((f) => f.title).join("、") || "无"}`,
				`章节 ${chapters.length}：`,
				...chapters.map((c) => `- 第${c.number}章 ${c.title}（${c.status}，${c.words} 字${c.issues?.length ? `，${c.issues.length} 条审稿意见` : ""}）`),
			].filter(Boolean);
			return reply(lines.join("\n"));
		},
	});

	ctx.tools.register({
		name: "novel_outline",
		label: "小说设定",
		description: "Create or redo the foundations of a novel: world and blueprint, volumes, characters, events. Without `only`, runs every stage from `from` on. Takes a few minutes.",
		parameters: Type.Object({
			work: Type.String(),
			idea: Type.Optional(Type.String({ description: "The idea for the book; needed the first time" })),
			only: Type.Optional(Type.Union(INIT_STAGES.map((s) => Type.Literal(s)))),
			from: Type.Optional(Type.Union(INIT_STAGES.map((s) => Type.Literal(s)))),
			guidance: Type.Optional(Type.String()),
			chapters: Type.Optional(Type.Number({ description: "Planned total chapters" })),
		}),
		async execute(_id, p, signal, _u, tctx) {
			const w = await resolveWork(tctx.cwd, p.work);
			const done = await runAndWait(w.workspace, w.work.name, "novel.init", { idea: p.idea, only: p.only, from: p.from, guidance: p.guidance, chapters: p.chapters }, signal);
			return reply(`设定已更新：${((done.output as { stages?: string[] })?.stages ?? []).join("、")}。用 novel_overview 查看。`);
		},
	});

	ctx.tools.register({
		name: "novel_edit",
		label: "编辑设定",
		description: "Add, change or remove a character, event, foreshadow or volume of a novel. For a change pass the item's id and only the fields to change.",
		parameters: Type.Object({
			work: Type.String(),
			kind: Type.Union([Type.Literal("character"), Type.Literal("event"), Type.Literal("foreshadow"), Type.Literal("volume")]),
			action: Type.Union([Type.Literal("upsert"), Type.Literal("delete")]),
			item: Type.Record(Type.String(), Type.Any(), { description: "Fields: character{name,role,profile,relations,status}; event{title,summary,chapter,status}; foreshadow{title,detail,plantedChapter,expectedChapter,status}; volume{title,summary,startChapter,endChapter}" }),
		}),
		async execute(_id, p, _s, _u, tctx) {
			const w = await resolveWork(tctx.cwd, p.work);
			const id = await editNovel(w.dir, p.kind, p.action, p.item as Record<string, unknown>);
			ctx.notifyChanged();
			return reply(`已${p.action === "delete" ? "删除" : "保存"}（id ${id ?? "-"}）。`);
		},
	});

	ctx.tools.register({
		name: "novel_write_chapter",
		label: "写章节",
		description: "Write one chapter of a novel with the studio's pipeline (context, draft, editor check, summary, record updates) and save it. Takes a few minutes. The chapter text is saved under works/<work>/novel/chapters/.",
		parameters: Type.Object({ work: Type.String(), chapter: Type.Number(), brief: Type.Optional(Type.String({ description: "What this chapter must cover" })) }),
		async execute(_id, p, signal, _u, tctx) {
			const w = await resolveWork(tctx.cwd, p.work);
			const done = await runAndWait(w.workspace, w.work.name, "novel.chapter", { number: p.chapter, brief: p.brief }, signal);
			const o = done.output as { title: string; words: number; retries: number; warnings: string[] };
			return reply(`${o.title} 已写好（${o.words} 字，重写 ${o.retries} 次）。${o.warnings.length ? `\n注意：${o.warnings.join("；")}` : ""}`, o);
		},
	});

	ctx.tools.register({
		name: "novel_plan_next",
		label: "推演剧情",
		description: "Draft several plans for the next chapter, have them scored, and keep them for the user to choose. The best one is marked chosen and used when the chapter is written.",
		parameters: Type.Object({ work: Type.String(), chapter: Type.Optional(Type.Number({ description: "Default: the chapter after the last one written" })), count: Type.Optional(Type.Number()), guidance: Type.Optional(Type.String()) }),
		async execute(_id, p, signal, _u, tctx) {
			const w = await resolveWork(tctx.cwd, p.work);
			const chapter = p.chapter ?? ((await listChapters(w.dir)).at(-1)?.number ?? 0) + 1;
			await runAndWait(w.workspace, w.work.name, "novel.plot", { chapter, count: p.count, guidance: p.guidance }, signal);
			const plots = (await loadNovel(w.dir)).plots.filter((x) => x.chapter === chapter);
			return reply(plots.map((x, i) => `方案 ${i + 1}${x.selected ? "（已选定）" : ""}${x.score ? ` 评分 ${x.score}` : ""}：\n${x.text}`).join("\n\n"));
		},
	});

	ctx.tools.register({
		name: "novel_review",
		label: "审查小说",
		description: "Review chapters for setting conflicts, contradictions, missed foreshadows and pacing. Issues are saved on the chapters; with fix=true every chapter that has issues is rewritten to answer them.",
		parameters: Type.Object({ work: Type.String(), from: Type.Optional(Type.Number()), to: Type.Optional(Type.Number()), fix: Type.Optional(Type.Boolean()) }),
		async execute(_id, p, signal, _u, tctx) {
			const w = await resolveWork(tctx.cwd, p.work);
			const done = await runAndWait(w.workspace, w.work.name, "novel.review", { from: p.from, to: p.to }, signal);
			const o = done.output as { reviewed: number; issues: number; high: number };
			const withIssues = (await listChapters(w.dir)).filter((c) => c.issues?.length && c.number >= (p.from ?? 1) && c.number <= (p.to ?? Infinity));
			if (p.fix) for (const c of withIssues) await runAndWait(w.workspace, w.work.name, "novel.fix", { number: c.number }, signal);
			const lines = withIssues.map((c) => `第${c.number}章 ${c.title}：\n${(c.issues ?? []).map((i) => `  - [${i.severity}] ${i.type}：${i.desc}`).join("\n")}`);
			return reply(`审了 ${o.reviewed} 章，${o.issues} 条意见（严重 ${o.high}）${p.fix ? "，已按意见修改" : ""}。${lines.length ? `\n${lines.join("\n")}` : ""}`);
		},
	});

	ctx.tools.register({
		name: "novel_polish",
		label: "去 AI 味",
		description: "Rewrite a chapter to remove AI-sounding phrasing without changing the plot. The old text is kept in chapters/.history.",
		parameters: Type.Object({ work: Type.String(), chapter: Type.Number() }),
		async execute(_id, p, signal, _u, tctx) {
			const w = await resolveWork(tctx.cwd, p.work);
			await runAndWait(w.workspace, w.work.name, "novel.polish", { number: p.chapter }, signal);
			return reply(`第 ${p.chapter} 章已润色。`);
		},
	});
}
