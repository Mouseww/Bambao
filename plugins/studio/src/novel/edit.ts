import { str } from "./json.ts";
import { type Character, type Foreshadow, type NovelEvent, type NovelSettings, type Volume, newId, updateNovel } from "./model.ts";

export type EditKind = "character" | "event" | "foreshadow" | "volume";

const LIST = { character: "characters", event: "events", foreshadow: "foreshadows", volume: "volumes" } as const;

const int = (v: unknown): number | undefined => {
	const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : NaN;
	return Number.isFinite(n) && n >= 1 ? Math.floor(n) : undefined;
};

type Item = Record<string, unknown>;
const has = (o: Item, k: string) => Object.prototype.hasOwnProperty.call(o, k);

function patchCharacter(c: Character, o: Item): void {
	if (has(o, "name") && str(o.name, 60)) c.name = str(o.name, 60);
	if (has(o, "role")) c.role = str(o.role, 20);
	if (has(o, "profile")) c.profile = str(o.profile, 1200);
	if (has(o, "relations")) c.relations = str(o.relations, 600);
	if (has(o, "status")) c.status = str(o.status, 300);
}

function patchEvent(e: NovelEvent, o: Item): void {
	if (has(o, "title") && str(o.title, 120)) e.title = str(o.title, 120);
	if (has(o, "summary")) e.summary = str(o.summary, 600);
	if (has(o, "chapter")) e.chapter = int(o.chapter);
	if (o.status === "planned" || o.status === "done") e.status = o.status;
	if (has(o, "volumeId")) e.volumeId = str(o.volumeId, 20) || undefined;
	const order = int(o.order);
	if (order) e.order = order;
}

function patchForeshadow(f: Foreshadow, o: Item): void {
	if (has(o, "title") && str(o.title, 80)) f.title = str(o.title, 80);
	if (has(o, "detail")) f.detail = str(o.detail, 400);
	if (has(o, "plantedChapter")) f.plantedChapter = int(o.plantedChapter);
	if (has(o, "expectedChapter")) f.expectedChapter = int(o.expectedChapter);
	if (has(o, "resolvedChapter")) f.resolvedChapter = int(o.resolvedChapter);
	if (o.status === "open" || o.status === "resolved" || o.status === "dropped") f.status = o.status;
}

function patchVolume(v: Volume, o: Item): void {
	if (has(o, "title") && str(o.title, 60)) v.title = str(o.title, 60);
	if (has(o, "summary")) v.summary = str(o.summary, 800);
	if (has(o, "startChapter")) v.startChapter = int(o.startChapter);
	if (has(o, "endChapter")) v.endChapter = int(o.endChapter);
}

/** Adds, changes or removes one character, event, foreshadow or volume. Returns the item's id. */
export async function editNovel(dir: string, kind: EditKind, action: "upsert" | "delete", item: Item): Promise<string | undefined> {
	if (!(kind in LIST)) throw new Error("不认识的类型");
	let id = str(item.id, 20) || undefined;
	await updateNovel(dir, (n) => {
		const key = LIST[kind];
		const list = n[key] as { id: string }[];
		if (action === "delete") {
			if (!id) throw new Error("缺少 id");
			(n[key] as unknown[]) = list.filter((x) => x.id !== id);
			return;
		}
		const hit = id ? list.find((x) => x.id === id) : undefined;
		if (kind === "character") {
			const c = (hit as Character | undefined) ?? { id: (id = newId()), name: "", role: "配角", profile: "", relations: "", status: "" };
			patchCharacter(c, item);
			if (!c.name) throw new Error("角色需要名字");
			if (!hit) n.characters.push(c);
		} else if (kind === "event") {
			const e = (hit as NovelEvent | undefined) ?? { id: (id = newId()), order: n.events.reduce((m, x) => Math.max(m, x.order), 0) + 1, title: "", summary: "", status: "planned" as const };
			patchEvent(e, item);
			if (!e.title) throw new Error("事件需要标题");
			if (!hit) n.events.push(e);
		} else if (kind === "foreshadow") {
			const f = (hit as Foreshadow | undefined) ?? { id: (id = newId()), title: "", detail: "", status: "open" as const };
			patchForeshadow(f, item);
			if (!f.title) throw new Error("伏笔需要标题");
			if (!hit) n.foreshadows.push(f);
		} else {
			const v = (hit as Volume | undefined) ?? { id: (id = newId()), title: "", summary: "" };
			patchVolume(v, item);
			if (!v.title) throw new Error("分卷需要标题");
			if (!hit) n.volumes.push(v);
		}
	});
	return id;
}

/** Saves the book-level text and the writing settings; unknown fields are ignored. */
export async function saveNovelFields(dir: string, patch: Item): Promise<void> {
	await updateNovel(dir, (n) => {
		if (has(patch, "premise")) n.premise = str(patch.premise, 1500);
		if (has(patch, "worldview")) n.worldview = str(patch.worldview, 6000);
		if (has(patch, "blueprint")) n.blueprint = str(patch.blueprint, 6000);
		if (has(patch, "style")) n.style = str(patch.style, 1500);
		const s = patch.settings as Partial<NovelSettings> | undefined;
		if (s && typeof s === "object") {
			const cl = (v: unknown, lo: number, hi: number) => (typeof v === "number" && Number.isFinite(v) ? Math.max(lo, Math.min(hi, Math.round(v))) : undefined);
			n.settings.targetWords = cl(s.targetWords, 300, 20000) ?? n.settings.targetWords;
			n.settings.recentFull = cl(s.recentFull, 0, 10) ?? n.settings.recentFull;
			n.settings.contextBudget = cl(s.contextBudget, 4000, 200000) ?? n.settings.contextBudget;
			n.settings.maxRetries = cl(s.maxRetries, 0, 5) ?? n.settings.maxRetries;
			if (typeof s.pov === "string") n.settings.pov = s.pov.trim().slice(0, 40) || n.settings.pov;
			if (typeof s.review === "boolean") n.settings.review = s.review;
			if ("model" in s) n.settings.model = s.model && typeof s.model.provider === "string" && typeof s.model.id === "string" ? { provider: s.model.provider, id: s.model.id } : undefined;
			if (s.steps && typeof s.steps === "object") for (const k of ["summary", "structure", "foreshadow", "plotNext"] as const) if (typeof s.steps[k] === "boolean") n.settings.steps[k] = s.steps[k];
		}
	});
}
