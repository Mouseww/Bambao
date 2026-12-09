// browser_fetch against a local HTTP server: text extraction, selectors, links, JSON, charset, limits.
import { type Server, createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fetchPage, render } from "../src/fetch.ts";
import { linksOf, mainText, parseHtml, select } from "../src/html.ts";

const ARTICLE = `<!doctype html><html><head><title>Hello &amp; welcome</title><style>p{color:red}</style><script>var x="<p>no</p>";</script></head>
<body><nav><a href="/home">Home</a></nav>
<article><h1>Headline</h1><p>${"First paragraph of the story. ".repeat(10)}</p><ul><li>one<li>two</ul>
<p class="note">A <b>bold</b> note&nbsp;here.<br>Next line</p><a href="/a?x=1">Read more</a> <a href="#top">top</a> <a href="javascript:void(0)">js</a> <a href="/a?x=1">dup</a></article>
<footer>Footer junk</footer></body></html>`;

let server: Server;
let base: string;

beforeAll(async () => {
	server = createServer((req, res) => {
		const url = req.url ?? "/";
		if (url === "/article") res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(ARTICLE);
		else if (url === "/json") res.writeHead(200, { "content-type": "application/json" }).end('{"a":1,"b":[true]}');
		else if (url === "/gbk") res.writeHead(200, { "content-type": "text/html; charset=gbk" }).end(Buffer.from([0xc4, 0xe3, 0xba, 0xc3]));
		else if (url === "/redirect") res.writeHead(302, { location: "/json" }).end();
		else if (url === "/spa") res.writeHead(200, { "content-type": "text/html" }).end('<html><body><div id="root"></div><script src="/app.js"></script></body></html>');
		else if (url === "/png") res.writeHead(200, { "content-type": "image/png" }).end(Buffer.alloc(10));
		else if (url === "/slow") setTimeout(() => res.end("late"), 3000);
		else if (url === "/echo") res.writeHead(200, { "content-type": "text/plain" }).end(String(req.headers["x-token"] ?? "none"));
		else if (url === "/big") res.writeHead(200, { "content-type": "text/plain" }).end("x".repeat(3_000_000));
		else res.writeHead(404, { "content-type": "text/plain" }).end("nope");
	});
	await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
	base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

describe("html reader", () => {
	it("keeps the article, drops chrome and scripts, decodes entities", () => {
		const text = mainText(parseHtml(ARTICLE));
		expect(text).toContain("# Headline");
		expect(text).toContain("- one\n- two");
		expect(text).toContain("A bold note here.\nNext line");
		expect(text).not.toContain("Footer junk");
		expect(text).not.toContain("color:red");
		expect(text).not.toContain("no</p>");
	});

	it("selects with tag, class, descendant and comma selectors", () => {
		const root = parseHtml(ARTICLE);
		expect(select(root, "p.note")).toHaveLength(1);
		expect(select(root, "article li")).toHaveLength(2);
		expect(select(root, "h1, footer")).toHaveLength(2);
		expect(select(root, "a[href='/a?x=1']")).toHaveLength(2);
		expect(() => select(root, "div > p")).toThrow("不支持的选择器");
	});

	it("lists http links once, resolved against the page, skipping anchors and javascript:", () => {
		const links = linksOf(parseHtml(ARTICLE), "https://example.com/dir/page");
		expect(links.map((l) => l.url)).toEqual(["https://example.com/home", "https://example.com/a?x=1"]);
		expect(links[1]!.text).toBe("Read more");
	});
});

describe("browser_fetch", () => {
	const get = (path: string, extra: object = {}) => fetchPage({ url: base + path, ...extra }, "en-US");

	it("returns title and readable text", async () => {
		const out = await get("/article");
		expect(out).toMatch(/^HTTP 200 text\/html/);
		expect(out).toContain("标题：Hello & welcome");
		expect(out).toContain("# Headline");
	});

	it("applies selector and links mode", async () => {
		expect(await get("/article", { selector: "p.note" })).toContain("A bold note here.");
		const links = await get("/article", { mode: "links" });
		expect(links).toContain("1. Home | " + base + "/home");
		expect(await get("/article", { selector: ".missing" })).toContain("没有元素匹配");
		await expect(get("/article", { selector: "a > b" })).rejects.toThrow("不支持的选择器");
	});

	it("pretty prints JSON, follows redirects and passes headers", async () => {
		const json = await get("/redirect");
		expect(json).toContain(`${base}/json`);
		expect(json).toContain('"b": [\n    true\n  ]');
		expect(await get("/echo", { headers: { "X-Token": "abc", Host: "evil" } })).toContain("abc");
	});

	it("decodes the declared charset", async () => {
		expect(await get("/gbk")).toContain("你好");
	});

	it("pages long text with offset", async () => {
		const first = await get("/big", { maxChars: 500 });
		expect(first).toContain("已截断");
		expect(first).toContain("只读取了前面一部分");
		const next = await get("/big", { maxChars: 500, offset: 500 });
		expect(next.length).toBeLessThan(900);
	});

	it("hints at client-rendered pages and skips binaries", async () => {
		expect(await get("/spa")).toContain("browser_navigate");
		expect(await get("/png")).toContain("二进制");
		expect(await get("/missing")).toMatch(/^HTTP 404/);
	});

	it("rejects bad schemes, times out and reports connection errors as text-able errors", async () => {
		await expect(get("")).resolves.toBeTypeOf("string");
		await expect(fetchPage({ url: "file:///etc/passwd" }, "en-US")).rejects.toThrow("http(s)");
		await expect(fetchPage({ url: `${base}/slow`, timeoutMs: 1000 }, "en-US")).rejects.toThrow("超时");
		await expect(fetchPage({ url: "http://127.0.0.1:1/" }, "en-US")).rejects.toThrow("请求失败");
	});

	it("render leaves non-HTML text alone", () => {
		expect(render("plain words", "text/plain", "http://x", { url: "http://x" }, false, "HTTP 200")).toContain("plain words");
	});
});
