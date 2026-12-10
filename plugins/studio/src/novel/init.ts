import type { NovelDeps } from "./chapter.ts";
import { objectsOf, parseJson, str } from "./json.ts";
import { type Character, type NovelEvent, type Volume, loadNovel, newId, updateNovel } from "./model.ts";
import { CHARACTERS_SYSTEM, EVENTS_SYSTEM, VOLUMES_SYSTEM, WORLD_SYSTEM } from "./prompts.ts";

export const INIT_STAGES = ["world", "volumes", "characters", "events"] as const;
export type InitStage = (typeof INIT_STAGES)[number];

export interface InitOptions {
	/** The user's idea for the book; used when the book has no premise yet. */
	idea?: string;
	/** Run this stage and every later one; default is everything. */
	from?: InitStage;
	/** Run only the named stage. */
	only?: InitStage;
	guidance?: string;
	/** Total chapters to plan; sets the volume ranges. */
	chapters?: number;
}

const MIN_EVENTS = 4;

function bookFacts(n: Awaited<ReturnType<typeof loadNovel>>, title: string, genre?: string): string {
	return [`书名：《${title}》${genre ? `（${genre}）` : ""}`, n.premise && `简介：${n.premise}`, n.blueprint && `蓝图：\n${n.blueprint}`, n.worldview && `世界观：\n${n.worldview}`].filter(Boolean).join("\n\n");
}

/** Sets up the book's foundations in order. Each stage can be redone alone; redoing one leaves the earlier ones as they are. */
export async function initNovel(deps: NovelDeps, o: InitOptions): Promise<InitStage[]> {
	const stages: InitStage[] = o.only ? [o.only] : INIT_STAGES.slice(o.from ? INIT_STAGES.indexOf(o.from) : 0);
	const guidance = o.guidance ? `\n\n用户的补充要求：${o.guidance}` : "";
	const ran: InitStage[] = [];
	for (const [i, stage] of stages.entries()) {
		deps.signal?.throwIfAborted();
		deps.progress?.(i, stages.length, { world: "世界观与蓝图", volumes: "分卷", characters: "角色", events: "事件" }[stage]);
		if (stage === "world") await stageWorld(deps, o, guidance);
		else if (stage === "volumes") await stageVolumes(deps, o, guidance);
		else if (stage === "characters") await stageCharacters(deps, guidance);
		else await stageEvents(deps, guidance);
		await updateNovel(deps.dir, (n) => {
			if (!n.initDone.includes(stage)) n.initDone.push(stage);
		});
		ran.push(stage);
	}
	deps.progress?.(stages.length, stages.length, "完成");
	return ran;
}

async function stageWorld(deps: NovelDeps, o: InitOptions, guidance: string): Promise<void> {
	const n = await loadNovel(deps.dir);
	const idea = o.idea?.trim() || n.premise;
	if (!idea) throw new Error("请先写下这本书的创意或简介");
	const raw = await deps.llm({ system: WORLD_SYSTEM, prompt: `书名：《${deps.title}》${deps.genre ? `\n题材：${deps.genre}` : ""}\n创意：${idea}${guidance}`, signal: deps.signal });
	const j = parseJson<Record<string, unknown>>(raw);
	if (!j || typeof j !== "object" || !str(j.blueprint) || !str(j.worldview)) throw new Error("没有拿到完整的蓝图和世界观，请重试");
	await updateNovel(deps.dir, (x) => {
		x.premise = str(j.premise, 1500) || idea;
		x.blueprint = str(j.blueprint, 6000);
		x.worldview = str(j.worldview, 6000);
		x.style = str(j.style, 1500) || x.style;
	});
}

async function stageVolumes(deps: NovelDeps, o: InitOptions, guidance: string): Promise<void> {
	const n = await loadNovel(deps.dir);
	if (!n.blueprint) throw new Error("请先生成蓝图");
	const total = Math.max(10, Math.min(o.chapters ?? 120, 3000));
	const raw = await deps.llm({ system: VOLUMES_SYSTEM, prompt: `${bookFacts(n, deps.title, deps.genre)}\n\n全书预计 ${total} 章，请分成 3–8 卷。${guidance}`, signal: deps.signal });
	const list = objectsOf<Record<string, unknown>>(raw, "volumes");
	const volumes: Volume[] = list
		.map((v) => ({ id: newId(), title: str(v.title, 60), summary: str(v.summary, 800), startChapter: toInt(v.startChapter), endChapter: toInt(v.endChapter) }))
		.filter((v) => v.title);
	if (!volumes.length) throw new Error("没有拿到分卷，请重试");
	// Ranges the model got wrong are repaired so every chapter belongs to one volume.
	let next = 1;
	for (const [i, v] of volumes.entries()) {
		v.startChapter = next;
		const end = v.endChapter && v.endChapter >= next ? v.endChapter : next + Math.ceil(total / volumes.length) - 1;
		v.endChapter = i === volumes.length - 1 ? Math.max(end, total) : end;
		next = v.endChapter + 1;
	}
	await updateNovel(deps.dir, (x) => {
		x.volumes = volumes;
		// Events belonged to the old volumes.
		x.events = x.events.filter((e) => e.status === "done");
		x.initDone = x.initDone.filter((s) => s !== "events");
	});
}

async function stageCharacters(deps: NovelDeps, guidance: string): Promise<void> {
	const n = await loadNovel(deps.dir);
	if (!n.blueprint) throw new Error("请先生成蓝图");
	const raw = await deps.llm({ system: CHARACTERS_SYSTEM, prompt: `${bookFacts(n, deps.title, deps.genre)}${guidance}`, signal: deps.signal });
	const made: Character[] = objectsOf<Record<string, unknown>>(raw, "characters")
		.map((c) => ({ id: newId(), name: str(c.name, 60), role: str(c.role, 20) || "配角", profile: str(c.profile, 1200), relations: str(c.relations, 600), status: str(c.status, 300) }))
		.filter((c) => c.name);
	if (!made.length) throw new Error("没有拿到角色，请重试");
	await updateNovel(deps.dir, (x) => {
		// A character the user already has keeps their own text.
		const keep = x.characters;
		x.characters = [...keep, ...made.filter((c) => !keep.some((k) => k.name === c.name))];
	});
}

async function stageEvents(deps: NovelDeps, guidance: string): Promise<void> {
	const n = await loadNovel(deps.dir);
	if (!n.volumes.length) throw new Error("请先生成分卷");
	const events: NovelEvent[] = n.events.filter((e) => e.status === "done");
	let order = events.reduce((m, e) => Math.max(m, e.order), 0);
	for (const [i, v] of n.volumes.entries()) {
		deps.signal?.throwIfAborted();
		deps.progress?.(i, n.volumes.length, `事件：${v.title}`);
		const roster = n.characters.map((c) => c.name).join("、");
		const base = `${bookFacts(n, deps.title, deps.genre)}\n\n角色：${roster || "（待定）"}\n\n# 要规划的这一卷\n《${v.title}》第 ${v.startChapter}–${v.endChapter} 章\n${v.summary}\n请规划 ${Math.max(MIN_EVENTS, Math.min(12, Math.ceil(((v.endChapter ?? 0) - (v.startChapter ?? 0) + 1) / 5)))} 个左右的关键事件。${guidance}`;
		let got = objectsOf<Record<string, unknown>>(await deps.llm({ system: EVENTS_SYSTEM, prompt: base, signal: deps.signal }), "events");
		// A cut-off or thin answer gets one top-up that names what already exists.
		if (got.length < MIN_EVENTS) {
			const have = got.map((e) => `- ${str(e.title, 80)}`).join("\n");
			const more = objectsOf<Record<string, unknown>>(await deps.llm({ system: EVENTS_SYSTEM, prompt: `${base}\n\n已经有这些事件，请接着往后补充，不要重复：\n${have || "（无）"}`, signal: deps.signal }), "events");
			got = [...got, ...more];
		}
		const seen = new Set<string>();
		for (const e of got) {
			const title = str(e.title, 120);
			if (!title || seen.has(title)) continue;
			seen.add(title);
			const ch = toInt(e.chapter);
			events.push({ id: newId(), order: ++order, volumeId: v.id, title, summary: str(e.summary, 600), chapter: ch && ch >= (v.startChapter ?? 1) && ch <= (v.endChapter ?? Infinity) ? ch : undefined, status: "planned" });
		}
		if (!seen.size) throw new Error(`《${v.title}》没有拿到事件，请重试`);
	}
	await updateNovel(deps.dir, (x) => {
		x.events = events;
	});
}

function toInt(v: unknown): number | undefined {
	const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
	return Number.isFinite(n) && n >= 1 ? Math.floor(n) : undefined;
}
