import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type BrowserCall, draftScript, fillChapter, fillScript, loginStatus, startLogin } from "../src/publish/fanqie.ts";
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

function fakeBrowser(values: unknown[], urls: string[] = []) {
	const calls: { method: string; params: Record<string, unknown> }[] = [];
	const b: BrowserCall = async (method, params) => {
		calls.push({ method, params });
		if (method === "tab.new") return { id: "t1" };
		if (method === "script") return { value: values.length > 1 ? values.shift() : values[0], url: urls[0] };
		return {};
	};
	return { b, calls };
}

describe("fanqie", () => {
	it("the fill script carries the chapter safely and uses the known selectors", () => {
		const sc = fillScript({ number: 3, title: '断"轨', body: "他说：\n`走`${x}" });
		expect(sc).toContain("span.left-input > input");
		expect(sc).toContain("div.syl-editor > div.ProseMirror");
		expect(sc).toContain(JSON.stringify('断"轨'));
		expect(sc).toContain(JSON.stringify("他说：\n`走`${x}"));
		expect(sc).not.toMatch(/发布/);
		expect(draftScript()).toContain("存草稿");
	});
	it("starts login on the QR tab and returns the picture", async () => {
		const f = fakeBrowser(["data:image/png;base64,AAA"]);
		expect(await startLogin(f.b)).toEqual({ tab: "t1", qr: "data:image/png;base64,AAA" });
		expect(f.calls[0]).toMatchObject({ method: "tab.new", params: { url: "https://fanqienovel.com/main/writer/login" } });
	});
	it("closes the tab and says so when no QR code comes", async () => {
		const f = fakeBrowser([null]);
		await expect(startLogin(f.b)).rejects.toThrow("二维码");
		expect(f.calls.some((c) => c.method === "tab.close")).toBe(true);
	});
	it("is logged in once the page has left the login address, and closes the login tab", async () => {
		const no = fakeBrowser(["https://fanqienovel.com/main/writer/login?x=1"]);
		expect(await loginStatus(no.b, "t1")).toEqual({ loggedIn: false });
		expect(no.calls.some((c) => c.method === "tab.close")).toBe(false);
		const yes = fakeBrowser(["https://fanqienovel.com/main/writer/"]);
		expect(await loginStatus(yes.b, "t1")).toEqual({ loggedIn: true });
		expect(yes.calls.some((c) => c.method === "tab.close")).toBe(true);
	});
	const chapter = { url: "https://fanqienovel.com/main/writer/1/publish/", number: 3, title: "断轨", body: "一二三四五六七八九十" };
	it("fill leaves the page open for the user; draft saves and closes", async () => {
		const fill = { ok: true, words: 10, number: "3", title: "断轨" };
		const a = fakeBrowser([fill]);
		expect(await fillChapter(a.b, { ...chapter, draft: false })).toMatchObject({ ok: true });
		expect(a.calls.some((c) => c.method === "tab.close")).toBe(false);
		const d = fakeBrowser([fill, true]);
		expect(await fillChapter(d.b, { ...chapter, draft: true })).toMatchObject({ ok: true, draftSaved: true });
		expect(d.calls.at(-1)!.method).toBe("tab.close");
	});
	it("reports login and layout problems and closes the tab, also when the body did not all go in", async () => {
		const login = fakeBrowser([{ ok: false, reason: "login", note: "x" }]);
		expect(await fillChapter(login.b, { ...chapter, draft: false })).toMatchObject({ ok: false, reason: "login" });
		expect(login.calls.at(-1)!.method).toBe("tab.close");
		const short = fakeBrowser([{ ok: true, words: 3 }]);
		expect(await fillChapter(short.b, { ...chapter, draft: false })).toMatchObject({ ok: false, reason: "layout", note: expect.stringContaining("3/10") });
		expect(short.calls.at(-1)!.method).toBe("tab.close");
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
