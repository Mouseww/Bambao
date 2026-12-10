const CN_DIGITS: Record<string, number> = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };

/** 一二三…九十九百 → number; digits pass through. NaN when it is neither. */
export function chapterNumber(raw: string): number {
	if (/^\d+$/.test(raw)) return Number(raw);
	let total = 0;
	let cur = 0;
	for (const ch of raw) {
		if (ch === "百") {
			total += (cur || 1) * 100;
			cur = 0;
		} else if (ch === "十") {
			total += (cur || 1) * 10;
			cur = 0;
		} else if (ch in CN_DIGITS) cur = CN_DIGITS[ch]!;
		else return NaN;
	}
	return total + cur;
}

const HEAD = /^[#\s*]*第\s*([0-9零一二两三四五六七八九十百]+)\s*章[\s:：·、.\-—]*(.*?)[#\s*]*$/;

export interface Split {
	/** The chapter number the writer put in the heading, if any. */
	number?: number;
	title: string;
	body: string;
	hasHeading: boolean;
}

/** Splits "第N章 名\n\n正文" into heading and body. Without a heading the whole text is the body. */
export function splitChapter(text: string, fallbackNumber: number): Split {
	const clean = text.replace(/\r\n/g, "\n").trim();
	const lines = clean.split("\n");
	const first = lines.findIndex((l) => l.trim());
	if (first < 0) return { title: `第${fallbackNumber}章`, body: "", hasHeading: false };
	const m = HEAD.exec(lines[first]!.trim());
	if (!m) return { title: `第${fallbackNumber}章`, body: clean, hasHeading: false };
	const n = chapterNumber(m[1]!);
	const name = (m[2] ?? "").trim();
	return { number: Number.isFinite(n) ? n : undefined, title: name ? `第${Number.isFinite(n) ? n : fallbackNumber}章 ${name}` : `第${Number.isFinite(n) ? n : fallbackNumber}章`, body: lines.slice(first + 1).join("\n").trim(), hasHeading: true };
}

/** Straight double quotes → curly pairs, runs of blank lines → one, trailing spaces off. */
export function normalizeBody(body: string): string {
	let open = true;
	const quoted = body.replace(/"/g, () => ((open = !open), open ? "”" : "“"));
	// The loop above flips before it emits, so the first quote of a pair becomes “ and the next ”.
	return quoted
		.replace(/[ \t]+$/gm, "")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
}

/** Latin letters make up too much of a text that should be Chinese. */
export function mostlyChinese(text: string): boolean {
	const cjk = (text.match(/[\u4e00-\u9fff]/g) ?? []).length;
	const latin = (text.match(/[A-Za-z]/g) ?? []).length;
	return cjk > 0 && latin <= cjk * 0.3;
}

export function joinChapter(title: string, body: string): string {
	return `${title}\n\n${body}\n`;
}
