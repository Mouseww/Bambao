import { objectsOf, parseJson, str } from "../novel/json.ts";
import { type Comic, type ComicCharacter, type ComicPage, type Panel, newId, renumber, updateComic } from "./model.ts";

export const STORYBOARD_SYSTEM = `你是漫画分镜师。把给定的故事改编成漫画分镜。只输出 JSON，不要任何别的文字：
{"characters": [{"name": "角色名", "appearance": "外貌：年龄、发型发色、五官、体型、服装、标志性特征，60–120 字，只写看得见的"}],
 "pages": [{"title": "这一页的小标题", "panels": [{"shot": "远景|全景|中景|近景|特写", "scene": "画面里能看到什么：场景、人物的位置动作表情、光线氛围，40–100 字，不写心理活动", "characters": ["出场角色名"], "dialogue": [{"speaker": "角色名", "text": "台词，每句不超过 20 字"}], "caption": "旁白，可省略"}]}]}
规则：
1. 每页 3–6 格，景别要有变化，重要的情节用大一点的景别和特写突出。
2. scene 只描述画面，不要写台词和文字，也不要写“漫画风格”这类画风词。
3. characters 列出所有出场角色（包含 characters 里没有的新角色）；appearance 要足够具体，让不同的格里人物保持一致。
4. 台词要口语化、短；能用画面说明的不要用旁白。`;

export interface StoryboardInput {
	text: string;
	pages: number;
	llm: (req: { system: string; prompt: string; signal?: AbortSignal }) => Promise<string>;
	signal?: AbortSignal;
	/** Existing characters, so the model keeps their looks. */
	known: ComicCharacter[];
	mode: "replace" | "append";
	guidance?: string;
}

/** Turns a story into pages of panels and saves them. Characters seen for the first time are added (without a picture). */
export async function storyboard(dir: string, input: StoryboardInput): Promise<{ pages: number; panels: number; newCharacters: number }> {
	const roster = input.known.map((c) => `- ${c.name}：${c.appearance}`).join("\n");
	const prompt = `${roster ? `已有角色（外貌要沿用）：\n${roster}\n\n` : ""}要改编的故事：\n${input.text}\n\n请改编成约 ${input.pages} 页分镜。${input.guidance ? `\n用户的要求：${input.guidance}` : ""}`;
	const raw = await input.llm({ system: STORYBOARD_SYSTEM, prompt, signal: input.signal });
	const j = parseJson<{ characters?: unknown; pages?: unknown }>(raw);
	const rawPages = Array.isArray(j?.pages) ? (j!.pages as Record<string, unknown>[]) : objectsOf<Record<string, unknown>>(raw, "pages");
	if (!rawPages.length) throw new Error("没有拿到分镜，请重试");
	const rawChars = Array.isArray(j?.characters) ? (j!.characters as Record<string, unknown>[]) : [];

	let newCharacters = 0;
	let panels = 0;
	await updateComic(dir, (c: Comic) => {
		for (const o of rawChars) {
			const name = str(o?.name, 40);
			if (!name || c.characters.some((x) => x.name === name)) continue;
			c.characters.push({ id: newId(), name, appearance: str(o.appearance, 600), locked: false });
			newCharacters++;
		}
		const byName = (n: string) => c.characters.find((x) => x.name === n);
		const pages: ComicPage[] = [];
		for (const rp of rawPages) {
			const list = Array.isArray(rp?.panels) ? (rp.panels as Record<string, unknown>[]) : [];
			const ps: Panel[] = [];
			for (const rpn of list) {
				const scene = str(rpn?.scene, 600);
				if (!scene) continue;
				const ids: string[] = [];
				for (const nm of Array.isArray(rpn.characters) ? rpn.characters : []) {
					const name = str(nm, 40);
					if (!name) continue;
					let ch = byName(name);
					if (!ch) {
						ch = { id: newId(), name, appearance: "", locked: false };
						c.characters.push(ch);
						newCharacters++;
					}
					if (!ids.includes(ch.id)) ids.push(ch.id);
				}
				const dialogue = (Array.isArray(rpn.dialogue) ? (rpn.dialogue as Record<string, unknown>[]) : []).flatMap((d) => {
					const text = str(d?.text, 120);
					return text ? [{ ...(str(d.speaker, 40) ? { speaker: str(d.speaker, 40) } : {}), text }] : [];
				});
				const caption = str(rpn.caption, 200);
				ps.push({ id: newId(), shot: str(rpn.shot, 8) || "中景", scene, characters: ids, dialogue, ...(caption ? { caption } : {}), status: "empty" });
			}
			if (ps.length) pages.push({ id: newId(), number: 0, title: str(rp?.title, 60), panels: ps.slice(0, 9) });
		}
		if (!pages.length) throw new Error("分镜里没有可用的格子，请重试");
		c.pages = input.mode === "append" ? [...c.pages, ...pages] : pages;
		renumber(c);
		panels = pages.reduce((n, p) => n + p.panels.length, 0);
	});
	return { pages: rawPages.length, panels, newCharacters };
}
