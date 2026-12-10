import { makePdf, makeZip } from "../../lib/archive.ts";

/** Draws an SVG (with embedded pictures) to a canvas and returns the canvas. */
export async function svgToCanvas(svg: string, width: number, height: number, scale = 1): Promise<HTMLCanvasElement> {
	const img = new Image();
	img.decoding = "async";
	const loaded = new Promise<void>((resolve, reject) => {
		img.onload = () => resolve();
		img.onerror = () => reject(new Error("页面渲染失败"));
	});
	img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
	await loaded;
	const canvas = document.createElement("canvas");
	canvas.width = Math.round(width * scale);
	canvas.height = Math.round(height * scale);
	const ctx = canvas.getContext("2d");
	if (!ctx) throw new Error("浏览器不支持画布");
	ctx.fillStyle = "#fff";
	ctx.fillRect(0, 0, canvas.width, canvas.height);
	ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
	return canvas;
}

export const toBlob = (canvas: HTMLCanvasElement, type: "image/png" | "image/jpeg", quality?: number): Promise<Blob> =>
	new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("导出失败"))), type, quality));

const bytesOf = async (b: Blob) => new Uint8Array(await b.arrayBuffer());

export interface PageSvg {
	number: number;
	svg: string;
	width: number;
	height: number;
}

export async function pagesToPngs(pages: PageSvg[]): Promise<{ name: string; data: Uint8Array }[]> {
	const out: { name: string; data: Uint8Array }[] = [];
	for (const p of pages) out.push({ name: `page-${String(p.number).padStart(2, "0")}.png`, data: await bytesOf(await toBlob(await svgToCanvas(p.svg, p.width, p.height), "image/png")) });
	return out;
}

/** All pages one above the other in a single picture. */
export async function longImage(pages: PageSvg[]): Promise<Blob> {
	const canvases = await Promise.all(pages.map((p) => svgToCanvas(p.svg, p.width, p.height)));
	const out = document.createElement("canvas");
	out.width = Math.max(...canvases.map((c) => c.width));
	out.height = canvases.reduce((n, c) => n + c.height, 0);
	const ctx = out.getContext("2d")!;
	ctx.fillStyle = "#fff";
	ctx.fillRect(0, 0, out.width, out.height);
	let y = 0;
	for (const c of canvases) {
		ctx.drawImage(c, 0, y);
		y += c.height;
	}
	return toBlob(out, "image/png");
}

export async function pagesToPdf(pages: PageSvg[]): Promise<Blob> {
	const list: { jpeg: Uint8Array; width: number; height: number }[] = [];
	for (const p of pages) {
		const c = await svgToCanvas(p.svg, p.width, p.height);
		list.push({ jpeg: await bytesOf(await toBlob(c, "image/jpeg", 0.92)), width: c.width, height: c.height });
	}
	return new Blob([makePdf(list) as BlobPart], { type: "application/pdf" });
}

export async function pagesToZip(pages: PageSvg[]): Promise<Blob> {
	return new Blob([makeZip(await pagesToPngs(pages)) as BlobPart], { type: "application/zip" });
}

export function download(blob: Blob, name: string): void {
	const url = URL.createObjectURL(blob);
	const a = document.createElement("a");
	a.href = url;
	a.download = name;
	document.body.appendChild(a);
	a.click();
	a.remove();
	setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
