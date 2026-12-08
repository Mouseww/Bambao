// LinuxDo post as images (the forum wants AI-written text posted as pictures).
//   node docs/promo/linuxdo-v2/render.mjs        -> docs/promo/linuxdo-v2/out/NN-*.png, 1080 css px wide at 1.5x
// Copy lives in cards.mjs; screenshots come from docs/images/v2/zh.
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { cards } from "./cards.mjs";

const require = createRequire(`${process.env.APPDATA}/npm/node_modules/`);
const { chromium } = require("playwright");
const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "../../..");
const out = join(here, "out");
mkdirSync(out, { recursive: true });
const shot = (name) => pathToFileURL(join(repo, "docs/images/v2/zh", name)).href;
const logo = pathToFileURL(join(repo, "docs/images/logo.svg")).href;

const CSS = `
*{box-sizing:border-box;margin:0;padding:0}
body{width:1080px;font-family:"HarmonyOS Sans SC","MiSans","PingFang SC","Microsoft YaHei UI","Microsoft YaHei",sans-serif;color:#1d2420;
  background:radial-gradient(900px 500px at 85% 0%,rgba(63,214,138,.16),transparent 70%),#f7f6f2}
.card{padding:72px 64px 76px}
.kicker{display:flex;align-items:center;gap:14px;font-size:24px;font-weight:700;color:#12a566;letter-spacing:1px;margin-bottom:18px}
.kicker b{display:grid;place-items:center;width:40px;height:40px;border-radius:12px;background:#12a566;color:#fff;font-size:21px}
h1{font-size:60px;line-height:1.28;font-weight:800;letter-spacing:.5px}
h2{font-size:48px;line-height:1.3;font-weight:800;margin-bottom:28px;display:flex;align-items:center;gap:16px;flex-wrap:wrap}
.badge{font-size:24px;font-weight:700;color:#fff;background:linear-gradient(90deg,#0e9a5f,#3fd68a);padding:6px 16px;border-radius:999px}
p{font-size:31px;line-height:1.78;margin:0 0 22px}
.lead{font-size:33px;color:#2a332e}
ul,ol{list-style:none;margin:6px 0 26px}
li{font-size:30px;line-height:1.7;margin:0 0 16px;padding-left:34px;position:relative}
ul li::before{content:"";position:absolute;left:4px;top:19px;width:12px;height:12px;border-radius:50%;background:#12a566}
ol{counter-reset:n}
ol li{counter-increment:n;padding-left:52px}
ol li::before{content:counter(n);position:absolute;left:0;top:6px;width:36px;height:36px;border-radius:50%;background:#e3f4ea;color:#0e8a54;font-weight:800;font-size:22px;display:grid;place-items:center}
li b,p b{color:#0e8a54}
.shot{margin:14px 0 34px;border-radius:18px;overflow:hidden;background:#fff;box-shadow:0 0 0 1px rgba(0,0,0,.08),0 18px 44px rgba(20,40,30,.14)}
.shot img{display:block;width:100%}
.cap{font-size:23px;color:#6b746f;text-align:center;margin:-20px 0 30px}
.chips{display:flex;flex-wrap:wrap;gap:14px;margin:6px 0 30px}
.chip{font:600 28px/1 "JetBrains Mono","Cascadia Mono",Consolas,monospace;padding:14px 22px;border-radius:14px;background:#17201b;color:#7ef0b2}
.note{font-size:27px;line-height:1.7;color:#4b544f;background:#fff;border:1px solid rgba(0,0,0,.08);border-left:6px solid #12a566;border-radius:12px;padding:20px 26px;margin:8px 0 26px}
pre{font:500 25px/1.65 "JetBrains Mono","Cascadia Mono",Consolas,monospace;background:#17201b;color:#d7f5e4;border-radius:16px;padding:26px 30px;margin:8px 0 30px;white-space:pre}
pre i{color:#6f8a7b;font-style:normal}
.brand{display:flex;align-items:center;gap:16px;font-size:34px;font-weight:800;margin-bottom:40px}
.brand img{width:64px;height:64px;border-radius:14px}
.sub{font-size:28px;color:#58625c;margin:22px 0 30px;line-height:1.6}
.tag{display:inline-block;font-size:28px;font-weight:700;color:#0e8a54;background:#e3f4ea;border-radius:999px;padding:12px 26px;margin-bottom:40px}
.link{font:700 30px/1.4 "JetBrains Mono",Consolas,monospace;color:#0e8a54}
.foot{margin-top:30px;font-size:24px;color:#8a928d}
`;

/** Turns one card's blocks into HTML. Blocks: {p}, {lead}, {ul:[]}, {ol:[]}, {img,cap}, {chips:[]}, {note}, {pre}, {html}. */
const block = (b) => {
	if (b.p) return `<p>${b.p}</p>`;
	if (b.lead) return `<p class="lead">${b.lead}</p>`;
	if (b.ul) return `<ul>${b.ul.map((x) => `<li>${x}</li>`).join("")}</ul>`;
	if (b.ol) return `<ol>${b.ol.map((x) => `<li>${x}</li>`).join("")}</ol>`;
	if (b.img) return `<div class="shot"><img src="${shot(b.img)}"></div>${b.cap ? `<div class="cap">${b.cap}</div>` : ""}`;
	if (b.chips) return `<div class="chips">${b.chips.map((c) => `<span class="chip">${c}</span>`).join("")}</div>`;
	if (b.note) return `<div class="note">${b.note}</div>`;
	if (b.pre) return `<pre>${b.pre}</pre>`;
	if (b.html) return b.html.replaceAll("{logo}", logo);
	throw new Error(`unknown block ${JSON.stringify(b)}`);
};
const page = (c, i) => `<!doctype html><html><head><meta charset="utf-8"><style>${CSS}</style></head><body><div class="card">
	${c.kicker ? `<div class="kicker"><b>${i}</b>${c.kicker}</div>` : ""}
	${c.title ? `<h2>${c.title}${c.badge ? `<span class="badge">${c.badge}</span>` : ""}</h2>` : ""}
	${c.blocks.map(block).join("\n")}
</div></body></html>`;

const browser = await chromium.launch({ channel: "chrome" });
const pg = await browser.newPage({ viewport: { width: 1080, height: 1000 }, deviceScaleFactor: 1.5 });
for (const [i, c] of cards.entries()) {
	const html = join(out, `${c.name}.html`);
	writeFileSync(html, page(c, i));
	await pg.goto(pathToFileURL(html).href);
	await pg.evaluate(() => Promise.all([...document.images].map((im) => im.decode().catch(() => {}))));
	const file = join(out, `${String(i + 1).padStart(2, "0")}-${c.name}.png`);
	await pg.screenshot({ path: file, fullPage: true });
	const h = await pg.evaluate(() => document.body.scrollHeight);
	console.log(file.split(/[\\/]/).pop(), `1080x${h}`);
}
await browser.close();
