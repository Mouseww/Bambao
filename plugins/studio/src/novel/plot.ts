import { chapterContext, type NovelDeps } from "./chapter.ts";
import { parseJson } from "./json.ts";
import { type PlotOption, newId, updateNovel } from "./model.ts";
import { PLOT_JUDGE_SYSTEM, PLOT_SYSTEM } from "./prompts.ts";

/** At most this many drafts are written at the same time. */
const PARALLEL = 3;

/**
 * Writes `count` different plans for a chapter, has an editor score them, and keeps all of them (the best one is
 * marked selected unless the user already picked one for this chapter). Earlier unselected plans of the chapter go.
 */
export async function generatePlots(deps: NovelDeps, o: { chapter: number; count?: number; guidance?: string }): Promise<PlotOption[]> {
	const count = Math.max(1, Math.min(o.count ?? 3, 5));
	const context = await chapterContext(deps, o.chapter, o.guidance);
	const ask = (i: number) =>
		deps.llm({
			system: PLOT_SYSTEM,
			prompt: `${context}\n\n# 任务\n推演第 ${o.chapter} 章的走向。${o.guidance ? `用户的想法：${o.guidance}\n` : ""}这是第 ${i + 1}/${count} 个方案，请尽量和常规思路拉开差异。`,
			signal: deps.signal,
		});

	const texts: string[] = [];
	for (let i = 0; i < count; i += PARALLEL) {
		const batch = await Promise.allSettled(Array.from({ length: Math.min(PARALLEL, count - i) }, (_, k) => ask(i + k)));
		for (const r of batch) {
			if (r.status === "fulfilled" && r.value.trim()) texts.push(r.value.trim());
			else if (r.status === "rejected" && deps.signal?.aborted) throw r.reason;
		}
	}
	if (!texts.length) throw new Error("没有生成出任何方案");

	let scores: (number | undefined)[] = texts.map(() => undefined);
	let reasons: string[] = texts.map(() => "");
	let best = 0;
	if (texts.length > 1) {
		try {
			const listing = texts.map((t, i) => `## 方案 ${i}\n${t}`).join("\n\n");
			const j = parseJson<{ scores?: unknown; best?: unknown; reasons?: unknown }>(await deps.llm({ system: PLOT_JUDGE_SYSTEM, prompt: `${context}\n\n# 第 ${o.chapter} 章的几个方案\n${listing}`, signal: deps.signal }));
			if (j) {
				const sc: unknown[] = Array.isArray(j.scores) ? j.scores : [];
				const rs: unknown[] = Array.isArray(j.reasons) ? j.reasons : [];
				scores = texts.map((_, i) => (typeof sc[i] === "number" ? (sc[i] as number) : undefined));
				reasons = texts.map((_, i) => (typeof rs[i] === "string" ? (rs[i] as string) : ""));
				if (typeof j.best === "number" && j.best >= 0 && j.best < texts.length) best = Math.floor(j.best);
			}
		} catch (err) {
			if (deps.signal?.aborted) throw err;
			// Without a verdict the first plan stands.
		}
	}

	const now = Date.now();
	const made: PlotOption[] = texts.map((text, i) => ({ id: newId(), chapter: o.chapter, text, score: scores[i], verdict: reasons[i] || undefined, createdAt: now }));
	await updateNovel(deps.dir, (n) => {
		const userPick = n.plots.some((p) => p.chapter === o.chapter && p.selected);
		n.plots = [...n.plots.filter((p) => p.chapter !== o.chapter || p.selected), ...made];
		if (!userPick) made[best]!.selected = true;
	});
	return made;
}

/** Marks one plan as the chosen one for its chapter. */
export async function selectPlot(dir: string, id: string): Promise<void> {
	await updateNovel(dir, (n) => {
		const hit = n.plots.find((p) => p.id === id);
		if (!hit) throw new Error("方案不存在");
		for (const p of n.plots) if (p.chapter === hit.chapter) p.selected = p.id === id;
	});
}

export async function editPlot(dir: string, id: string, text: string): Promise<void> {
	await updateNovel(dir, (n) => {
		const hit = n.plots.find((p) => p.id === id);
		if (!hit) throw new Error("方案不存在");
		hit.text = text.trim().slice(0, 4000);
	});
}
