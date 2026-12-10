import { readFile } from "node:fs/promises";
import { extname, join } from "node:path";
import type { Comic, ComicPage, Panel } from "./model.ts";

export interface Rect {
	x: number;
	y: number;
	w: number;
	h: number;
}

/** Panels per row for a page of `n` panels. */
export function rowPlan(n: number): number[] {
	const fixed: Record<number, number[]> = { 1: [1], 2: [1, 1], 3: [1, 2], 4: [2, 2], 5: [2, 1, 2], 6: [2, 2, 2] };
	if (fixed[n]) return fixed[n]!;
	const rows: number[] = [];
	let left = Math.max(1, n);
	while (left > 0) {
		const take = left >= 5 ? 3 : left === 4 ? 2 : left;
		rows.push(take);
		left -= take;
	}
	return rows;
}

/** Where each panel goes on a page of W x H: rows of equal height, panels in a row of equal width. */
export function panelRects(n: number, W: number, H: number, margin = 40, gutter = 20): Rect[] {
	const rows = rowPlan(n);
	const rowH = (H - margin * 2 - gutter * (rows.length - 1)) / rows.length;
	const out: Rect[] = [];
	rows.forEach((count, r) => {
		const w = (W - margin * 2 - gutter * (count - 1)) / count;
		for (let i = 0; i < count; i++) out.push({ x: margin + i * (w + gutter), y: margin + r * (rowH + gutter), w, h: rowH });
	});
	return out.slice(0, n);
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Breaks text into lines of at most `perLine` characters (wide characters count double). */
export function wrapText(text: string, perLine: number): string[] {
	const lines: string[] = [];
	let cur = "";
	let width = 0;
	for (const ch of text) {
		const w = /[\u0000-\u00ff]/.test(ch) ? 0.55 : 1;
		if (width + w > perLine && cur) {
			lines.push(cur);
			cur = "";
			width = 0;
		}
		cur += ch;
		width += w;
	}
	if (cur) lines.push(cur);
	return lines;
}

const MIME: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp" };

async function dataUri(dir: string, rel: string): Promise<string | undefined> {
	const mime = MIME[extname(rel).toLowerCase()];
	if (!mime) return undefined;
	try {
		return `data:${mime};base64,${(await readFile(join(dir, rel))).toString("base64")}`;
	} catch {
		return undefined;
	}
}

const FONT = "'PingFang SC','Microsoft YaHei','Noto Sans CJK SC',sans-serif";

function bubbles(panel: Panel, r: Rect): string {
	const size = Math.max(22, Math.min(30, r.w / 16));
	const perLine = Math.max(6, Math.floor((r.w * 0.62) / size));
	let y = r.y + 14;
	const out: string[] = [];
	for (const [i, d] of panel.dialogue.entries()) {
		const who = d.speaker ? `${d.speaker}：` : "";
		const lines = wrapText(`${who}${d.text}`, perLine);
		const bw = Math.min(r.w - 28, Math.max(...lines.map((l) => [...l].reduce((n, ch) => n + (/[\u0000-\u00ff]/.test(ch) ? 0.55 : 1), 0))) * size + 28);
		const bh = lines.length * (size + 6) + 18;
		const x = i % 2 === 0 ? r.x + 14 : r.x + r.w - 14 - bw;
		if (y + bh > r.y + r.h - 10) break;
		out.push(`<rect x="${x}" y="${y}" width="${bw}" height="${bh}" rx="${Math.min(26, bh / 2)}" fill="#fff" stroke="#111" stroke-width="3"/>`);
		lines.forEach((l, k) => out.push(`<text x="${x + 14}" y="${y + 12 + size + k * (size + 6) - 4}" font-size="${size}" font-family="${FONT}" fill="#111">${esc(l)}</text>`));
		y += bh + 10;
	}
	if (panel.caption) {
		const lines = wrapText(panel.caption, Math.max(8, Math.floor((r.w - 36) / (size * 0.85))));
		const bh = lines.length * (size + 4) + 14;
		const top = r.y + r.h - bh - 8;
		out.push(`<rect x="${r.x + 8}" y="${top}" width="${r.w - 16}" height="${bh}" fill="#fff7d6" stroke="#111" stroke-width="2.5"/>`);
		lines.forEach((l, k) => out.push(`<text x="${r.x + 20}" y="${top + 8 + size * 0.85 + k * (size + 4)}" font-size="${size * 0.85}" font-family="${FONT}" fill="#111">${esc(l)}</text>`));
	}
	return out.join("");
}

/**
 * One page as a standalone SVG: pictures cropped to their panels, speech bubbles and captions drawn as text on top
 * (the model never draws the words). Panels without a picture show a grey box with their scene note.
 */
export async function pageSvg(dir: string, comic: Comic, page: ComicPage, W = 1200, H = 1700): Promise<string> {
	const rects = panelRects(page.panels.length, W, H);
	const parts: string[] = [`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"><rect width="${W}" height="${H}" fill="#fff"/>`];
	for (const [i, panel] of page.panels.entries()) {
		const r = rects[i]!;
		const uri = panel.imagePath ? await dataUri(dir, panel.imagePath) : undefined;
		if (uri) {
			parts.push(`<clipPath id="c${i}"><rect x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}"/></clipPath>`);
			parts.push(`<image href="${uri}" x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}" preserveAspectRatio="xMidYMid slice" clip-path="url(#c${i})"/>`);
		} else {
			parts.push(`<rect x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}" fill="#e6e6e6"/>`);
			wrapText(panel.scene, Math.max(8, Math.floor(r.w / 26))).slice(0, 8).forEach((l, k) => parts.push(`<text x="${r.x + 20}" y="${r.y + 50 + k * 32}" font-size="22" font-family="${FONT}" fill="#888">${esc(l)}</text>`));
		}
		parts.push(`<rect x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}" fill="none" stroke="#111" stroke-width="5"/>`);
		parts.push(bubbles(panel, r));
	}
	parts.push("</svg>");
	return parts.join("");
}
