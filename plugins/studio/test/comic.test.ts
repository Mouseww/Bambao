import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Comic, inWork, loadComic, updateComic } from "../src/comic/model.ts";
import { type MediaCall, characterPrompt, panelPrompt, renderCharacter, renderPanel, shapeFor } from "../src/comic/render.ts";
import { storyboard } from "../src/comic/storyboard.ts";
import { pageSvg, panelRects, rowPlan, wrapText } from "../src/comic/svg.ts";

let dir: string;
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "comic-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const board = {
	characters: [
		{ name: "林澜", appearance: "短发女舰长，深蓝制服" },
		{ name: "周牧", appearance: "高个副官，左眉有疤" },
	],
	pages: [
		{ title: "断轨", panels: [
			{ shot: "远景", scene: "断裂的星轨横贯舷窗", characters: [], dialogue: [], caption: "三号航道" },
			{ shot: "近景", scene: "林澜盯着导航屏", characters: ["林澜"], dialogue: [{ speaker: "林澜", text: "信标呢？" }] },
			{ shot: "特写", scene: "周牧压低声音", characters: ["周牧", "陆砚"], dialogue: [{ speaker: "周牧", text: "不见了。" }] },
		] },
		{ title: "追查", panels: [{ shot: "中景", scene: "两人走向舰桥", characters: ["林澜", "周牧"], dialogue: [] }] },
	],
};

describe("storyboard", () => {
	it("saves pages and panels, adds new characters and links panel characters by name", async () => {
		const r = await storyboard(dir, { text: "故事", pages: 2, known: [], mode: "replace", llm: async () => `好的：\n${JSON.stringify(board)}` });
		expect(r).toMatchObject({ panels: 4, newCharacters: 3 });
		const c = await loadComic(dir);
		expect(c.pages.map((p) => p.number)).toEqual([1, 2]);
		expect(c.characters.map((x) => x.name)).toEqual(["林澜", "周牧", "陆砚"]);
		const lin = c.characters.find((x) => x.name === "林澜")!;
		expect(c.pages[0]!.panels[1]!.characters).toEqual([lin.id]);
		expect(c.pages[0]!.panels[2]!.characters).toHaveLength(2);
		expect(c.pages[0]!.panels.every((p) => p.status === "empty")).toBe(true);
	});
	it("sends known characters so looks stay the same, and appends on request", async () => {
		await storyboard(dir, { text: "故事", pages: 2, known: [], mode: "replace", llm: async () => JSON.stringify(board) });
		let prompt = "";
		const known = (await loadComic(dir)).characters;
		await storyboard(dir, { text: "续", pages: 1, known, mode: "append", llm: async (r) => ((prompt = r.prompt), JSON.stringify({ pages: [{ title: "新", panels: [{ shot: "中景", scene: "新的一页", characters: ["林澜"], dialogue: [] }] }] })) });
		expect(prompt).toContain("短发女舰长");
		const c = await loadComic(dir);
		expect(c.pages.map((p) => p.number)).toEqual([1, 2, 3]);
		expect(c.characters).toHaveLength(3);
	});
	it("fails on an unusable answer and leaves the comic alone", async () => {
		await expect(storyboard(dir, { text: "x", pages: 1, known: [], mode: "replace", llm: async () => "我不会" })).rejects.toThrow("分镜");
		await expect(storyboard(dir, { text: "x", pages: 1, known: [], mode: "replace", llm: async () => '{"pages": [{"title": "空", "panels": [{"shot": "中景"}]}]}' })).rejects.toThrow("可用");
		expect((await loadComic(dir)).pages).toEqual([]);
	});
});

describe("prompts and shapes", () => {
	it("keeps text out of the picture and ties people to their looks", async () => {
		await storyboard(dir, { text: "x", pages: 2, known: [], mode: "replace", llm: async () => JSON.stringify(board) });
		const c = await loadComic(dir);
		const p = panelPrompt(c, c.pages[0]!.panels[1]!, true);
		expect(p).toContain("近景镜头：林澜盯着导航屏");
		expect(p).toContain("短发女舰长");
		expect(p).toContain("与参考图保持一致");
		expect(p).toContain("不要出现任何文字");
		expect(panelPrompt(c, c.pages[0]!.panels[1]!, false)).not.toContain("参考图");
		expect(characterPrompt(c, c.characters[0]!)).toContain("纯白背景");
	});
	it("picks wide, tall or square pictures from the panel's shape", () => {
		expect(shapeFor(1000, 400)).toMatchObject({ aspectRatio: "16:9", size: "1536x1024" });
		expect(shapeFor(400, 800)).toMatchObject({ aspectRatio: "3:4" });
		expect(shapeFor(500, 500)).toMatchObject({ aspectRatio: "1:1" });
	});
});

describe("rendering", () => {
	const media = (log: { method: string; params: Record<string, unknown> }[], edit: boolean, fail = false): MediaCall =>
		async (method, params) => {
			log.push({ method, params });
			if (method === "capabilities") return { edit };
			if (fail) throw new Error("内容审核未通过");
			const out = join(String(params.saveDir), "img.png");
			mkdirSync(String(params.saveDir), { recursive: true });
			writeFileSync(out, "png");
			return { files: [{ path: out }], model: "p/m" };
		};
	const setup = async () => {
		await storyboard(dir, { text: "x", pages: 2, known: [], mode: "replace", llm: async () => JSON.stringify(board) });
		return loadComic(dir);
	};

	it("draws a character sheet and leaves it unlocked until accepted", async () => {
		const c = await setup();
		const log: { method: string; params: Record<string, unknown> }[] = [];
		const r = await renderCharacter({ dir, media: media(log, true) }, c.characters[0]!.id);
		expect(r.path).toBe("comic/characters/img.png");
		const after = (await loadComic(dir)).characters[0]!;
		expect(after).toMatchObject({ refPath: "comic/characters/img.png", locked: false });
		expect(log[0]!.params.aspectRatio).toBe("3:4");
	});
	it("refuses a character sheet for someone with no description", async () => {
		const c = await setup();
		await expect(renderCharacter({ dir, media: media([], true) }, c.characters.find((x) => x.name === "陆砚")!.id)).rejects.toThrow("外貌");
	});

	it("draws a panel with the locked characters' pictures as references", async () => {
		let c = await setup();
		const lin = c.characters[0]!;
		await updateComic(dir, (x) => void Object.assign(x.characters[0]!, { refPath: "comic/characters/lin.png", locked: true }));
		const log: { method: string; params: Record<string, unknown> }[] = [];
		const panel = c.pages[0]!.panels[1]!;
		const r = await renderPanel({ dir, media: media(log, true) }, panel.id);
		expect(r.warning).toBeUndefined();
		const gen = log.find((l) => l.method === "generate")!;
		expect(gen.params.imagePaths).toEqual([join(dir, "comic/characters/lin.png")]);
		expect(String(gen.params.saveDir)).toContain(join("comic", "panels", "01"));
		c = await loadComic(dir);
		expect(c.pages[0]!.panels[1]).toMatchObject({ status: "done", imagePath: "comic/panels/01/img.png" });
		void lin;
	});
	it("falls back to words when the model cannot take references, and says so", async () => {
		const c = await setup();
		await updateComic(dir, (x) => void Object.assign(x.characters[0]!, { refPath: "comic/characters/lin.png", locked: true }));
		const log: { method: string; params: Record<string, unknown> }[] = [];
		const r = await renderPanel({ dir, media: media(log, false) }, c.pages[0]!.panels[1]!.id);
		expect(r.warning).toContain("不支持参考图");
		expect(log.find((l) => l.method === "generate")!.params.imagePaths).toBeUndefined();
	});
	it("does not use a picture the user has not accepted", async () => {
		const c = await setup();
		await updateComic(dir, (x) => void Object.assign(x.characters[0]!, { refPath: "comic/characters/lin.png", locked: false }));
		const log: { method: string; params: Record<string, unknown> }[] = [];
		await renderPanel({ dir, media: media(log, true) }, c.pages[0]!.panels[1]!.id);
		expect(log.some((l) => l.method === "capabilities")).toBe(false);
	});
	it("records a failure on the panel and rethrows", async () => {
		const c = await setup();
		await expect(renderPanel({ dir, media: media([], true, true) }, c.pages[0]!.panels[0]!.id)).rejects.toThrow("内容审核");
		expect((await loadComic(dir)).pages[0]!.panels[0]).toMatchObject({ status: "failed", error: "内容审核未通过" });
	});
});

describe("model helpers", () => {
	it("keeps stored paths inside the work folder", () => {
		expect(inWork(dir, join(dir, "comic", "a.png"))).toBe("comic/a.png");
		expect(inWork(dir, "comic/b.png")).toBe("comic/b.png");
		expect(() => inWork(dir, "../x.png")).toThrow("不在作品文件夹");
		expect(() => inWork(dir, join(tmpdir(), "elsewhere.png"))).toThrow();
	});
});

describe("page svg", () => {
	it("plans rows and fills the page without overlap", () => {
		expect([1, 2, 3, 4, 5, 6, 7, 9].map((n) => rowPlan(n).reduce((a, b) => a + b, 0))).toEqual([1, 2, 3, 4, 5, 6, 7, 9]);
		const rects = panelRects(5, 1200, 1700);
		expect(rects).toHaveLength(5);
		for (const r of rects) {
			expect(r.x).toBeGreaterThanOrEqual(40);
			expect(r.x + r.w).toBeLessThanOrEqual(1160 + 0.001);
			expect(r.y + r.h).toBeLessThanOrEqual(1660 + 0.001);
		}
		for (let i = 0; i < rects.length; i++)
			for (let j = i + 1; j < rects.length; j++) {
				const a = rects[i]!;
				const b = rects[j]!;
				expect(a.x + a.w <= b.x + 0.001 || b.x + b.w <= a.x + 0.001 || a.y + a.h <= b.y + 0.001 || b.y + b.h <= a.y + 0.001).toBe(true);
			}
	});
	it("wraps Chinese text by width", () => {
		expect(wrapText("一二三四五六七八", 3)).toEqual(["一二三", "四五六", "七八"]);
		expect(wrapText("", 3)).toEqual([]);
	});
	it("draws the picture, the bubbles and the caption, and escapes text", async () => {
		const c: Comic = await (async () => {
			await storyboard(dir, { text: "x", pages: 2, known: [], mode: "replace", llm: async () => JSON.stringify(board) });
			return loadComic(dir);
		})();
		mkdirSync(join(dir, "comic"), { recursive: true });
		writeFileSync(join(dir, "comic", "a.png"), "pngbytes");
		c.pages[0]!.panels[0]!.imagePath = "comic/a.png";
		c.pages[0]!.panels[1]!.dialogue = [{ speaker: "林澜", text: '<信标> & "呢"' }];
		const svg = await pageSvg(dir, c, c.pages[0]!);
		expect(svg).toContain(`data:image/png;base64,${Buffer.from("pngbytes").toString("base64")}`);
		expect(svg).toContain("林澜：&lt;信标&gt; &amp; &quot;呢&quot;");
		expect(svg).toContain("三号航道");
		expect(svg.startsWith("<svg")).toBe(true);
		expect(svg).toContain("不见了");
		void readFileSync;
	});
	it("shows the scene note where there is no picture yet", async () => {
		await storyboard(dir, { text: "x", pages: 2, known: [], mode: "replace", llm: async () => JSON.stringify(board) });
		const c = await loadComic(dir);
		expect(await pageSvg(dir, c, c.pages[1]!)).toContain("两人走向舰桥");
	});
});
