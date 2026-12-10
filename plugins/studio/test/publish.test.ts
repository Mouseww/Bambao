import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fillPrompt, readOutcome } from "../src/publish/fanqie.ts";
import { addRecord, lastSent, listRecords } from "../src/publish/records.ts";
import { WechatClient, chapterHtml, explainWechat } from "../src/publish/wechat.ts";

let dir: string;
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "pub-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const reply = (o: unknown) => new Response(JSON.stringify(o), { status: 200 });

describe("wechat", () => {
	it("gets a token once, uploads cover and draft, and sends the article as given", async () => {
		const png = join(dir, "c.png");
		writeFileSync(png, "png");
		const calls: { url: string; init?: RequestInit }[] = [];
		const fetchFn = async (url: string, init?: RequestInit) => {
			calls.push({ url, init });
			if (url.includes("/token")) return reply({ access_token: "T", expires_in: 7200 });
			if (url.includes("add_material")) return reply({ media_id: "M1" });
			if (url.includes("draft/add")) return reply({ media_id: "D1" });
			throw new Error(url);
		};
		const c = new WechatClient({ appId: "a b", appSecret: "s", author: "笔名" }, fetchFn);
		const cover = await c.uploadCover(png);
		const id = await c.addDraft({ title: "第一章", digest: "摘要", html: "<p>x</p>", coverMediaId: cover });
		expect([cover, id]).toEqual(["M1", "D1"]);
		expect(calls.filter((x) => x.url.includes("/token"))).toHaveLength(1);
		expect(calls[0]!.url).toContain("appid=a%20b");
		expect(calls[1]!.url).toContain("type=thumb");
		const body = JSON.parse(String(calls[2]!.init!.body)).articles[0];
		expect(body).toMatchObject({ title: "第一章", author: "笔名", thumb_media_id: "M1", content: "<p>x</p>" });
	});
	it("refreshes an expired token", async () => {
		let t = 0;
		let n = 0;
		const c = new WechatClient({ appId: "a", appSecret: "s" }, async () => reply({ access_token: `T${++n}`, expires_in: 400 }), () => t);
		expect(await c.accessToken()).toBe("T1");
		t = 50_000;
		expect(await c.accessToken()).toBe("T1");
		t = 200_000;
		expect(await c.accessToken()).toBe("T2");
	});
	it("tells the user what to do about the IP whitelist and bad keys", async () => {
		const bad = (code: number) => new WechatClient({ appId: "a", appSecret: "s" }, async () => reply({ errcode: code, errmsg: "x" }));
		await expect(bad(40164).accessToken()).rejects.toThrow("IP 白名单");
		await expect(bad(40013).accessToken()).rejects.toThrow("AppID 或 AppSecret");
		expect(explainWechat(1, "boom")).toContain("boom");
	});
	it("rejects unsupported or oversized pictures before sending", async () => {
		const gif = join(dir, "a.bmp");
		writeFileSync(gif, "x");
		const c = new WechatClient({ appId: "a", appSecret: "s" }, async () => reply({ access_token: "T" }));
		await expect(c.uploadCover(gif)).rejects.toThrow("不支持");
		mkdirSync(join(dir, "x"));
	});
	it("makes escaped paragraphs and an optional footer", () => {
		const h = chapterHtml("他说 <b>\n\n\n走吧 & 去\n", { footer: "未完待续" });
		expect(h.match(/<p /g)).toHaveLength(3);
		expect(h).toContain("&lt;b&gt;");
		expect(h).toContain("&amp;");
		expect(h).toContain("未完待续");
	});
});

describe("fanqie", () => {
	it("tells the agent to stop before publishing and not to log in", () => {
		const p = fillPrompt({ book: "星海", title: "断轨", number: 3, body: "正文一段" });
		expect(p).toContain("《星海》");
		expect(p).toContain("章节序号填 3");
		expect(p).toContain("绝对不要点「发布」");
		expect(p).toContain("不要尝试登录");
		expect(p).toContain("正文一段");
	});
	it("counts only an explicit fill as success", () => {
		expect(readOutcome("已填好：第3章，3000 字").ok).toBe(true);
		expect(readOutcome("需要登录，请先扫码")).toMatchObject({ ok: false, reason: "login" });
		expect(readOutcome("找不到作品《星海》")).toMatchObject({ ok: false, reason: "book" });
		expect(readOutcome("我已经发布了")).toMatchObject({ ok: false, reason: "other" });
		expect(readOutcome("")).toMatchObject({ ok: false });
	});
});

describe("records", () => {
	it("keeps newest first and finds what was already sent", async () => {
		await addRecord(dir, { platform: "wechat-mp", chapter: 1, title: "a", mode: "draft", result: "failed" });
		await addRecord(dir, { platform: "wechat-mp", chapter: 1, title: "a", mode: "draft", result: "ok", detail: "D1" });
		await addRecord(dir, { platform: "fanqie", chapter: 2, title: "b", mode: "fill", result: "ok" });
		const all = await listRecords(dir);
		expect(all.map((r) => r.title)).toEqual(["b", "a", "a"]);
		expect(lastSent(all, "wechat-mp", 1)?.detail).toBe("D1");
		expect(lastSent(all, "wechat-mp", 2)).toBeUndefined();
		expect(lastSent(all, "fanqie", 1)).toBeUndefined();
	});
});
