// The Office scripts, embedded as strings because the desktop bundle only inlines TypeScript. They are written next to
// the skill and run with plain Node; libraries are installed into ~/.bambao/office-kit on first use.
// No backticks or dollar-brace sequences inside: they would end the template string.

export const OFFICE_KIT_SCRIPTS: Record<string, string> = {
	"scripts/docx.mjs": String.raw`// node docx.mjs spec.json out.docx : a Word document from a JSON description.
import { readFileSync } from "node:fs";
import { args, fail, load } from "./kit.mjs";

const { spec, out } = args("node docx.mjs spec.json out.docx");

async function main() {
	const d = await load("docx");
	const font = spec.font || "Microsoft YaHei";
	const LEVELS = [d.HeadingLevel.HEADING_1, d.HeadingLevel.HEADING_2, d.HeadingLevel.HEADING_3, d.HeadingLevel.HEADING_4];
	const ALIGN = { left: d.AlignmentType.LEFT, center: d.AlignmentType.CENTER, right: d.AlignmentType.RIGHT, justify: d.AlignmentType.JUSTIFIED };
	const run = (text, o = {}) => new d.TextRun({ text: String(text), font, bold: o.bold, italics: o.italic, size: o.size });
	const para = (b) => new d.Paragraph({ children: [run(b.text, b)], alignment: ALIGN[b.align || "left"], spacing: { after: 120 } });
	const children = [];
	if (spec.title) children.push(new d.Paragraph({ children: [run(spec.title, { bold: true, size: 40 })], heading: d.HeadingLevel.TITLE, alignment: d.AlignmentType.CENTER, spacing: { after: 240 } }));
	for (const b of spec.blocks || []) {
		if (b.type === "heading") children.push(new d.Paragraph({ children: [run(b.text, { bold: true })], heading: LEVELS[Math.min(Math.max((b.level || 1) - 1, 0), 3)], spacing: { before: 240, after: 120 } }));
		else if (b.type === "p") children.push(para(b));
		else if (b.type === "bullets") for (const t of b.items || []) children.push(new d.Paragraph({ children: [run(t)], bullet: { level: 0 } }));
		else if (b.type === "numbered") (b.items || []).forEach((t, i) => children.push(new d.Paragraph({ children: [run(String(i + 1) + ". " + t)], indent: { left: 360 } })));
		else if (b.type === "pagebreak") children.push(new d.Paragraph({ children: [new d.PageBreak()] }));
		else if (b.type === "image") {
			const w = b.width || 480;
			children.push(new d.Paragraph({ alignment: d.AlignmentType.CENTER, children: [new d.ImageRun({ data: readFileSync(b.path), transformation: { width: w, height: b.height || Math.round(w * 0.6) }, type: String(b.path).split(".").pop().toLowerCase() === "jpg" ? "jpg" : String(b.path).split(".").pop().toLowerCase() })] }));
			if (b.caption) children.push(new d.Paragraph({ children: [run(b.caption, { italic: true, size: 20 })], alignment: d.AlignmentType.CENTER }));
		} else if (b.type === "table") {
			const cols = (b.header || b.rows?.[0] || []).length;
			const cell = (t, head, right) => new d.TableCell({ shading: head ? { type: d.ShadingType.CLEAR, fill: "EEEEEE" } : undefined, children: [new d.Paragraph({ children: [run(t ?? "", { bold: head })], alignment: right ? d.AlignmentType.RIGHT : d.AlignmentType.LEFT })] });
			const isNum = (v) => typeof v === "number" || /^-?[\d,.]+%?$/.test(String(v));
			const rows = [];
			if (b.header) rows.push(new d.TableRow({ tableHeader: true, children: b.header.map((h) => cell(h, true, false)) }));
			for (const r of b.rows || []) rows.push(new d.TableRow({ cantSplit: true, children: Array.from({ length: cols }, (_, i) => cell(r[i], false, isNum(r[i]))) }));
			children.push(new d.Table({ width: { size: 100, type: d.WidthType.PERCENTAGE }, rows }));
			children.push(new d.Paragraph({ children: [] }));
		}
	}
	const footers = spec.pageNumbers === false ? undefined : { default: new d.Footer({ children: [new d.Paragraph({ alignment: d.AlignmentType.CENTER, children: [new d.TextRun({ children: [d.PageNumber.CURRENT], font })] })] }) };
	const doc = new d.Document({ creator: spec.author || "Bambao", title: spec.title || "", styles: { default: { document: { run: { font, size: 22 } } } }, sections: [{ footers, children }] });
	const { writeFileSync } = await import("node:fs");
	writeFileSync(out, await d.Packer.toBuffer(doc));
	process.stdout.write("Wrote " + out + "\n");
}
main().catch(fail);
`,
	"scripts/kit.mjs": String.raw`// Shared by the Office scripts: finds a library in the kit folder, installing it first when it is not there yet.
import { execFileSync } from "node:child_process";
import { mkdirSync, existsSync, writeFileSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const DIR = process.env.BAMBAO_OFFICE_KIT || join(homedir(), ".bambao", "office-kit");
const VERSIONS = { docx: "^9.0.0", exceljs: "^4.4.0", pptxgenjs: "^3.12.0" };
const REGISTRIES = ["https://registry.npmjs.org/", "https://registry.npmmirror.com/"];

function installed(name) {
	return existsSync(join(DIR, "node_modules", name, "package.json"));
}

function install(name) {
	mkdirSync(DIR, { recursive: true });
	const pkg = join(DIR, "package.json");
	if (!existsSync(pkg)) writeFileSync(pkg, JSON.stringify({ name: "bambao-office-kit", private: true }));
	const win = process.platform === "win32";
	const custom = process.env.npm_config_registry || process.env.NPM_CONFIG_REGISTRY;
	let last;
	for (const registry of custom ? [undefined] : REGISTRIES) {
		try {
			process.stderr.write("Installing " + name + " (first use only)...\n");
			const npmArgs = ["install", name + "@" + VERSIONS[name], "--no-audit", "--no-fund", "--loglevel=error", ...(registry ? ["--registry", registry] : [])];
			execFileSync(win ? "cmd.exe" : "npm", win ? ["/d", "/s", "/c", "npm", ...npmArgs] : npmArgs, { cwd: DIR, stdio: ["ignore", "ignore", "pipe"], timeout: 240000 });
			return;
		} catch (err) {
			last = err;
		}
	}
	const detail = last && last.stderr ? String(last.stderr).trim().split(/\r?\n/).slice(-4).join("\n") : String(last);
	throw new Error("Could not install " + name + ". Check the network, then run the command again.\n" + detail);
}

/** The module "name" from the kit folder, installed on first use. */
export async function load(name) {
	if (!installed(name)) install(name);
	const base = join(DIR, "node_modules", name);
	const pkg = JSON.parse(readFileSync(join(base, "package.json"), "utf8"));
	const require = createRequire(join(DIR, "x.js"));
	try {
		return require(name);
	} catch {
		const entry = typeof pkg.module === "string" ? pkg.module : pkg.main || "index.js";
		return import(pathToFileURL(join(base, entry)).href);
	}
}

/** Reads the JSON spec named on the command line; the output path is the second argument. */
export function args(usage) {
	const [spec, out] = process.argv.slice(2);
	if (!spec || !out) {
		process.stderr.write("Usage: " + usage + "\n");
		process.exit(2);
	}
	let json;
	try {
		json = JSON.parse(readFileSync(spec, "utf8"));
	} catch (err) {
		process.stderr.write("Cannot read the spec " + spec + ": " + err.message + "\n");
		process.exit(2);
	}
	return { spec: json, out };
}

export function fail(err) {
	process.stderr.write("Failed: " + (err && err.message ? err.message : String(err)) + "\n");
	process.exit(1);
}
`,
	"scripts/pptx.mjs": String.raw`// node pptx.mjs spec.json out.pptx : a slide deck from a JSON description.
import { args, fail, load } from "./kit.mjs";

const { spec, out } = args("node pptx.mjs spec.json out.pptx");

async function main() {
	const mod = await load("pptxgenjs");
	const Pptx = mod.default || mod;
	const p = new Pptx();
	p.layout = "LAYOUT_WIDE";
	const accent = (spec.accent || "C2410C").replace("#", "");
	const font = spec.font || "Microsoft YaHei";
	const W = 13.33;
	for (const s of spec.slides || []) {
		const slide = p.addSlide();
		if (s.notes) slide.addNotes(s.notes);
		if (s.layout === "title") {
			slide.background = { color: accent };
			slide.addText(s.title || "", { x: 0.8, y: 2.4, w: W - 1.6, h: 1.4, fontFace: font, fontSize: 40, bold: true, color: "FFFFFF" });
			if (s.subtitle) slide.addText(s.subtitle, { x: 0.8, y: 3.9, w: W - 1.6, h: 0.8, fontFace: font, fontSize: 20, color: "FFFFFF" });
			continue;
		}
		slide.addText(s.title || "", { x: 0.6, y: 0.35, w: W - 1.2, h: 0.9, fontFace: font, fontSize: 28, bold: true, color: "1F2937" });
		slide.addShape(p.ShapeType.rect, { x: 0.6, y: 1.25, w: 1.2, h: 0.06, fill: { color: accent }, line: { color: accent } });
		const body = { x: 0.6, y: 1.6, w: W - 1.2, h: 5.2 };
		if (s.bullets) slide.addText(s.bullets.map((t) => ({ text: String(t), options: { bullet: true, breakLine: true } })), { ...body, fontFace: font, fontSize: 20, color: "374151", paraSpaceAfter: 10, valign: "top" });
		if (s.table) {
			const rows = [(s.table.header || []).map((h) => ({ text: String(h), options: { bold: true, fill: { color: "F3F4F6" }, color: "111827" } })), ...(s.table.rows || []).map((r) => r.map((c) => ({ text: String(c ?? "") })))].filter((r) => r.length);
			slide.addTable(rows, { ...body, fontFace: font, fontSize: 14, border: { type: "solid", pt: 0.5, color: "D1D5DB" } });
		}
		if (s.image) slide.addImage({ path: s.image, x: 0.6, y: 1.6, w: s.imageWidth || 8, h: s.imageHeight || 5, sizing: { type: "contain", w: s.imageWidth || 8, h: s.imageHeight || 5 } });
		if (s.chart) {
			const types = { bar: p.ChartType.bar, line: p.ChartType.line, pie: p.ChartType.pie };
			slide.addChart(types[s.chart.type] || p.ChartType.bar, [{ name: s.chart.name || "", labels: s.chart.labels, values: s.chart.values }], { ...body, chartColors: [accent], showLegend: s.chart.type === "pie", showValue: true });
		}
	}
	await p.writeFile({ fileName: out });
	process.stdout.write("Wrote " + out + "\n");
}
main().catch(fail);
`,
	"scripts/xlsx.mjs": String.raw`// node xlsx.mjs spec.json out.xlsx : an Excel workbook from a JSON description. A string starting with "=" is a formula.
import { args, fail, load } from "./kit.mjs";

const { spec, out } = args("node xlsx.mjs spec.json out.xlsx");

async function main() {
	const ex = await load("exceljs");
	const Workbook = ex.Workbook || ex.default.Workbook;
	const wb = new Workbook();
	wb.creator = "Bambao";
	for (const s of spec.sheets || []) {
		const ws = wb.addWorksheet(s.name || "Sheet1", { views: s.freeze === false ? [] : [{ state: "frozen", ySplit: 1 }] });
		const cols = s.columns || [];
		ws.columns = cols.map((c) => ({ header: c.header, key: c.key || c.header, width: c.width || Math.max(10, String(c.header).length * 2 + 4), style: c.format ? { numFmt: c.format } : undefined }));
		for (const row of s.rows || []) {
			const values = Array.isArray(row) ? row : cols.map((c) => row[c.key || c.header]);
			ws.addRow(values.map((v) => (typeof v === "string" && v.startsWith("=") ? { formula: v.slice(1) } : v)));
		}
		const head = ws.getRow(1);
		head.font = { bold: true };
		head.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFEEEEEE" } };
		if (s.filter !== false && cols.length) ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: cols.length } };
		for (const c of cols.map((c, i) => [c, i + 1])) if (c[0].align) ws.getColumn(c[1]).alignment = { horizontal: c[0].align };
		if (s.totals && ws.rowCount > 1) {
			const last = ws.rowCount;
			const t = ws.addRow(cols.map((c, i) => (i === 0 ? s.totals.label || "Total" : s.totals.columns?.includes(c.key || c.header) ? { formula: "SUM(" + ws.getColumn(i + 1).letter + "2:" + ws.getColumn(i + 1).letter + last + ")" } : null)));
			t.font = { bold: true };
		}
	}
	await wb.xlsx.writeFile(out);
	process.stdout.write("Wrote " + out + "\n");
}
main().catch(fail);
`,
};

export const OFFICE_NODE_DOC = `# Office 脚本包（Node）

不依赖 Python 的 Office 生成脚本：把内容写成一个 JSON，交给脚本生成真正的 \`.docx\` / \`.xlsx\` / \`.pptx\`。依赖库（docx、exceljs、pptxgenjs）**第一次用到时自动安装**到 \`~/.bambao/office-kit\`，之后离线可用。

## 怎么用

1. 把内容写成 JSON 文件（下面有格式），放在对话所在的目录。
2. 在本技能目录下执行（\`<skill>\` 是这个 SKILL.md 所在的文件夹）：
   - \`node <skill>/scripts/docx.mjs spec.json 报告.docx\`
   - \`node <skill>/scripts/xlsx.mjs spec.json 预算.xlsx\`
   - \`node <skill>/scripts/pptx.mjs spec.json 复盘.pptx\`
3. 第一次会看到 "Installing ... (first use only)"，需要联网，等一会儿即可。装不上就把错误原样告诉用户（多半是网络），不要改用截图或别的格式顶替。
4. 命令成功会输出 \`Wrote <路径>\`。最终回复里用反引号单独写一遍完整路径。

系统没有 \`node\` 时，告诉用户「设置 → 运行时」里安装 Node.js，或改用 office-docx / office-xlsx / office-pptx 里的 Python 办法。

## docx 格式

\`\`\`json
{
  "title": "季度复盘", "author": "可选", "font": "Microsoft YaHei", "pageNumbers": true,
  "blocks": [
    { "type": "heading", "level": 1, "text": "一、业绩" },
    { "type": "p", "text": "结论先行。", "bold": false, "align": "left" },
    { "type": "bullets", "items": ["要点一", "要点二"] },
    { "type": "numbered", "items": ["步骤一", "步骤二"] },
    { "type": "table", "header": ["项目", "金额"], "rows": [["收入", "1,200"], ["占比", "35%"]] },
    { "type": "image", "path": "chart.png", "width": 480, "caption": "图 1 收入趋势" },
    { "type": "pagebreak" }
  ]
}
\`\`\`

标题层级是真正的 Heading 1–4，表头会在跨页时重复，数字列右对齐，页脚有页码。

## xlsx 格式

\`\`\`json
{
  "sheets": [{
    "name": "预算",
    "columns": [{ "header": "项目", "key": "n", "width": 18 }, { "header": "金额", "key": "a", "format": "#,##0", "align": "right" }],
    "rows": [{ "n": "差旅", "a": 12000 }, { "n": "培训", "a": 8000 }],
    "totals": { "label": "合计", "columns": ["a"] },
    "freeze": true, "filter": true
  }]
}
\`\`\`

- 行既可以是对象（按 key 取值），也可以是数组。
- 以 \`=\` 开头的字符串写成公式（如 \`"=B2*C2"\`），Excel 打开时重算，所以改数据会自动更新；不要把算好的数字硬写进去。
- \`totals\` 给指定列加 SUM 合计行。首行冻结、加筛选和表头底色是默认行为。

## pptx 格式

\`\`\`json
{
  "accent": "C2410C", "font": "Microsoft YaHei",
  "slides": [
    { "layout": "title", "title": "Q4 复盘", "subtitle": "华东区 · 2026" },
    { "title": "结论：提前完成目标", "bullets": ["收入 +18%", "续约率 -4pt"], "notes": "讲稿" },
    { "title": "数据", "table": { "header": ["区域", "收入"], "rows": [["华东", "120"]] } },
    { "title": "趋势", "chart": { "type": "bar", "labels": ["10月", "11月"], "values": [10, 12] } },
    { "title": "截图", "image": "shot.png", "imageWidth": 8, "imageHeight": 5 }
  ]
}
\`\`\`

一页一个观点，标题写成结论句。\`chart.type\` 取 bar / line / pie。

## 做不到的

这些脚本只覆盖常见版式。要沿用用户给的模板、复杂母版或精细排版时，改用 office-pptx / office-docx / office-xlsx 里的 Python 办法，在原文件上改。
`;
