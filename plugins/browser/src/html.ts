// A tolerant, dependency-free HTML reader for browser_fetch: tiny DOM, simple selectors, text and link extraction.

export interface El {
	tag: string;
	attrs: Record<string, string>;
	children: (El | string)[];
	parent: El | undefined;
}

const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
const RAW = new Set(["script", "style"]);
const DROP = new Set(["script", "style", "noscript", "template", "svg", "head", "iframe", "canvas", "object"]);
const BLOCK = new Set(["address", "article", "aside", "blockquote", "body", "dd", "details", "div", "dl", "dt", "fieldset", "figcaption", "figure", "footer", "form", "h1", "h2", "h3", "h4", "h5", "h6", "header", "hr", "li", "main", "nav", "ol", "p", "pre", "section", "table", "tr", "ul", "summary", "caption", "thead", "tbody", "tfoot"]);
/** Block elements that stack tightly, one per line, without a blank line between. */
const LINE = new Set(["li", "tr", "dt", "dd"]);
const CHROME = new Set(["nav", "footer", "aside", "header", "form"]);

const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "-", mdash: "-", hellip: "...", copy: "(c)", laquo: "<<", raquo: ">>", lsquo: "'", rsquo: "'", ldquo: '"', rdquo: '"', middot: "·", bull: "·" };

export function decodeEntities(s: string): string {
	return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, (m, e: string) => {
		if (e[0] === "#") {
			const code = e[1] === "x" || e[1] === "X" ? Number.parseInt(e.slice(2), 16) : Number.parseInt(e.slice(1), 10);
			return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
		}
		return NAMED[e.toLowerCase()] ?? m;
	});
}

const TOKEN = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<![^>]*>|<\?[^>]*>|<\/([a-zA-Z][\w:-]*)\s*>|<([a-zA-Z][\w:-]*)((?:"[^"]*"|'[^']*'|[^'">])*?)(\/?)>/g;
const ATTR = /([^\s=/"'<>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;

function parseAttrs(src: string): Record<string, string> {
	const out: Record<string, string> = {};
	for (const m of src.matchAll(ATTR)) out[m[1]!.toLowerCase()] ??= decodeEntities(m[2] ?? m[3] ?? m[4] ?? "");
	return out;
}

export function parseHtml(html: string): El {
	const root: El = { tag: "#root", attrs: {}, children: [], parent: undefined };
	let cur = root;
	const stack: El[] = [root];
	const push = (child: El | string) => cur.children.push(child);
	const pop = () => {
		stack.pop();
		cur = stack[stack.length - 1]!;
	};
	let last = 0;
	TOKEN.lastIndex = 0;
	for (let m = TOKEN.exec(html); m; m = TOKEN.exec(html)) {
		if (m.index > last) push(html.slice(last, m.index));
		last = TOKEN.lastIndex;
		if (m[1]) {
			const tag = m[1].toLowerCase();
			for (let i = stack.length - 1; i > 0; i--) {
				if (stack[i]!.tag === tag) {
					while (stack.length > i) pop();
					break;
				}
			}
		} else if (m[2]) {
			const tag = m[2].toLowerCase();
			// A few implied end tags, enough for real-world lists and paragraphs.
			if (tag === "p" && cur.tag === "p") pop();
			if (tag === "li") for (let i = stack.length - 1; i > 0 && !/^[ou]l$/.test(stack[i]!.tag); i--) if (stack[i]!.tag === "li") { while (stack.length > i) pop(); break; }
			const el: El = { tag, attrs: parseAttrs(m[3] ?? ""), children: [], parent: cur };
			push(el);
			if (RAW.has(tag) && !m[4]) {
				const end = html.slice(last).search(new RegExp(`</${tag}\\s*>`, "i"));
				last = end < 0 ? html.length : last + end;
				TOKEN.lastIndex = last;
				continue;
			}
			if (!VOID.has(tag) && !m[4]) {
				stack.push(el);
				cur = el;
			}
		}
	}
	if (last < html.length) push(html.slice(last));
	return root;
}

// ---------- selectors: compound (tag #id .class [attr] [attr=v]) joined by descendant spaces, and comma lists ----------

interface Compound {
	tag?: string;
	id?: string;
	classes: string[];
	attrs: { name: string; value?: string }[];
}

function parseCompound(s: string): Compound | undefined {
	const c: Compound = { classes: [], attrs: [] };
	const re = /^(?:([a-zA-Z][\w-]*|\*)|#([\w-]+)|\.([\w-]+)|\[([\w:-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\])/;
	let rest = s;
	while (rest) {
		const m = re.exec(rest);
		if (!m) return undefined;
		if (m[1] && m[1] !== "*") c.tag = m[1].toLowerCase();
		if (m[2]) c.id = m[2];
		if (m[3]) c.classes.push(m[3]);
		if (m[4]) c.attrs.push({ name: m[4].toLowerCase(), value: m[5] ?? m[6] ?? m[7] });
		rest = rest.slice(m[0].length);
	}
	return c;
}

function matches(el: El, c: Compound): boolean {
	if (c.tag && el.tag !== c.tag) return false;
	if (c.id && el.attrs.id !== c.id) return false;
	if (c.classes.length) {
		const have = new Set((el.attrs.class ?? "").split(/\s+/));
		if (!c.classes.every((k) => have.has(k))) return false;
	}
	return c.attrs.every((a) => (a.value === undefined ? a.name in el.attrs : el.attrs[a.name] === a.value));
}

/** Throws on a selector outside the supported subset, so the model gets told instead of an empty result. */
export function select(root: El, selector: string): El[] {
	const chains = selector.split(",").map((part) => {
		const comps = part.trim().split(/\s+/).filter(Boolean).map((p) => parseCompound(p));
		if (!comps.length || comps.some((c) => !c)) throw new Error(`不支持的选择器：${part.trim()}（只支持 标签、#id、.class、[属性]、[属性=值] 以及空格表示的后代）`);
		return comps as Compound[];
	});
	const out: El[] = [];
	const walk = (el: El) => {
		for (const child of el.children) {
			if (typeof child === "string") continue;
			if (chains.some((chain) => matchesChain(child, chain))) out.push(child);
			walk(child);
		}
	};
	walk(root);
	return out;
}

function matchesChain(el: El, chain: Compound[]): boolean {
	if (!matches(el, chain[chain.length - 1]!)) return false;
	let at: El | undefined = el.parent;
	for (let i = chain.length - 2; i >= 0; i--) {
		while (at && !matches(at, chain[i]!)) at = at.parent;
		if (!at) return false;
		at = at.parent;
	}
	return true;
}

// ---------- text ----------

export function textOf(root: El, opts: { dropChrome?: boolean } = {}): string {
	const out: string[] = [];
	const walk = (el: El, pre: boolean) => {
		for (const child of el.children) {
			if (typeof child === "string") {
				out.push(pre ? decodeEntities(child) : decodeEntities(child).replace(/\s+/g, " "));
				continue;
			}
			const t = child.tag;
			if (DROP.has(t) || child.attrs.hidden !== undefined || child.attrs["aria-hidden"] === "true") continue;
			if (opts.dropChrome && CHROME.has(t)) continue;
			if (t === "br") out.push("\n");
			else if (t === "img") {
				const alt = child.attrs.alt?.trim();
				if (alt) out.push(` [图: ${alt}] `);
			} else {
				const block = BLOCK.has(t);
				const nl = () => {
					if (LINE.has(t) && out.length && out[out.length - 1]!.endsWith("\n")) return;
					out.push("\n");
				};
				if (block) nl();
				if (/^h[1-6]$/.test(t)) out.push(`${"#".repeat(Number(t[1]))} `);
				else if (t === "li") out.push("- ");
				else if (t === "td" || t === "th") out.push(" | ");
				walk(child, pre || t === "pre");
				if (block) nl();
			}
		}
	};
	walk(root, false);
	return out
		.join("")
		.split("\n")
		.map((l) => l.replace(/[ \t]+/g, " ").trim())
		.join("\n")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
}

/** The page's title, if it has one. */
export function titleOf(root: El): string {
	const t = select(root, "title")[0];
	return t ? textOf({ ...t, tag: "#t" }).slice(0, 200) : "";
}

/** Article body: an explicit article/main when it holds real text, otherwise the body without navigation chrome. */
export function mainText(root: El): string {
	for (const sel of ["article", "main", "[role=main]"]) {
		const best = select(root, sel)
			.map((el) => textOf(el))
			.sort((a, b) => b.length - a.length)[0];
		if (best && best.length >= 200) return best;
	}
	const body = select(root, "body")[0] ?? root;
	return textOf(body, { dropChrome: true }) || textOf(body);
}

export interface PageLink {
	text: string;
	url: string;
}

export function linksOf(root: El, base: string, limit = 200): PageLink[] {
	let baseUrl = base;
	const baseEl = select(root, "base")[0]?.attrs.href;
	if (baseEl) {
		try {
			baseUrl = new URL(baseEl, base).href;
		} catch {
			/* keep the page URL */
		}
	}
	const seen = new Set<string>();
	const out: PageLink[] = [];
	for (const a of select(root, "a")) {
		const href = a.attrs.href?.trim();
		if (!href || href.startsWith("#")) continue;
		let url: URL;
		try {
			url = new URL(href, baseUrl);
		} catch {
			continue;
		}
		if (url.protocol !== "http:" && url.protocol !== "https:") continue;
		const key = url.href;
		if (seen.has(key)) continue;
		seen.add(key);
		out.push({ text: (textOf({ ...a, tag: "#a" }) || a.attrs.title || a.attrs["aria-label"] || "").replace(/\s+/g, " ").slice(0, 160), url: key });
		if (out.length >= limit) break;
	}
	return out;
}

/** Heuristic: a page that is mostly scripts and almost no text is probably rendered on the client. */
export function looksClientRendered(root: El, text: string): boolean {
	if (text.length >= 200) return false;
	return select(root, "script").length > 0;
}
